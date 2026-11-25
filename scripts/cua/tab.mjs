import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import { compactText, findSubmit, imageSize, loginFields, pickElement, tabRole, textChanges } from "./elements.mjs";
import { clip, isLabel, isObject, sleep } from "./util.mjs";

const BRAVE = "com.brave.Browser";

function shortHref(href, pageUrl) {
  try {
    const u = new URL(href), base = new URL(pageUrl);
    return u.origin === base.origin ? (u.pathname + u.search + u.hash) || "/" : u.href;
  } catch { return href; }
}

export function renderTabParts(tabId, snap, options = {}) {
  const head = `Tab ${tabId} "${clip(snap.title, 120)}" ${snap.url} [${snap.visibility ?? "?"}${snap.hasFocus ? ", user focused" : ""}]`;
  const text = clip(snap.text ?? "", options.textLimit ?? 1000);
  const all = snap.elements ?? [];
  const shownElements = all.filter(e => options.all || (e.visible !== false && (!options.viewport || e.inViewport !== false)));
  const omitted = all.length - shownElements.length;
  const lines = shownElements.map(e => {
    const role = tabRole(e);
    const secret = e.tag === "input" && String(e.type ?? "").toLowerCase() === "password";
    let line = `${e.index} ${role}`;
    if (e.label && !(secret && e.value !== undefined && e.label === String(e.value).trim().slice(0, 120))) line += ` "${clip(e.label, 80)}"`;
    if (secret) line += e.filled || (e.value !== undefined && e.value !== "") ? " (password, filled)" : " (password)";
    else if (e.value !== undefined && e.value !== "" && role !== "button") line += ` value="${clip(e.value, 80)}"`;
    if (e.checked !== undefined) line += e.checked ? " checked" : " unchecked";
    if (e.href) line += ` → ${clip(shortHref(e.href, snap.url), 80)}`;
    if (e.visible === false) line += " (hidden)";
    return line;
  });
  if (omitted) lines.push(`(${omitted} ${options.viewport ? "off-screen or hidden" : "hidden"} elements omitted; getAXState({ all: true }) shows them)`);
  return { state: [head, ...lines].join("\n"), display: [head, ...(text ? [`Text: ${text}`] : []), ...lines].join("\n") };
}

export const renderTabSnapshot = (tabId, snap, options) => renderTabParts(tabId, snap, options).display;

function resizeJpeg(bytes, maxEdge) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "cua-shot-"));
  const file = path.join(dir, "shot.jpg");
  writeFileSync(file, bytes);
  return new Promise(resolve => execFile("/usr/bin/sips", ["-Z", String(maxEdge), file], { timeout: 10_000 }, error => {
    let out = bytes;
    if (!error) { try { out = readFileSync(file); } catch {} }
    rmSync(dir, { recursive: true, force: true });
    resolve(out);
  }));
}

const CLOSED = /is not part of browser session|No tab with id/;
const closedTab = (error, tabId) => CLOSED.test(String(error?.message)) ? new Error(`Tab ${tabId} is closed or no longer in this cua session (agent tabs close when their session ends); cua.listTabs() shows open tabs, cua.open(url) starts a new one`) : error;
const UNATTACHED = /Debugger unattached|not attached|Detached while handling/i;

const signature = snap => JSON.stringify([snap.url, snap.title, (snap.elements ?? []).map(e => [e.index, e.label, e.value, e.checked, e.filled, e.visible]), snap.text]);

export function createTabs(ctx) {
  const userTabs = async () => (await ctx.obu("getUserTabs", {})) ?? [];
  const onTab = (method, params, timeoutMs) => ctx.obu(method, params, timeoutMs).catch(error => { throw closedTab(error, params.tabId ?? params.target?.tabId); });
  const cdp = (tabId, method, commandParams = {}) => onTab("executeCdp", { target: { tabId }, method, commandParams }, 17_000);

  async function attach(tabId) {
    if (ctx.attached.has(tabId)) return;
    await onTab("attach", { tabId });
    ctx.attached.add(tabId);
    await Promise.all([
      cdp(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {}),
      cdp(tabId, "Page.setWebLifecycleState", { state: "active" }).catch(() => {}),
    ]);
  }

  async function withDebugger(tabId, fn) {
    await attach(tabId);
    try { return await fn(); }
    catch (error) {
      if (!UNATTACHED.test(String(error?.message))) throw error;
      ctx.attached.delete(tabId);
      await attach(tabId);
      return fn();
    }
  }

  function bind(info) {
    const tabId = info.id;
    const key = `tab:${tabId}`;
    let binding;
    let lastText = null;
    let lastUrl = null;
    let settleNext = false;
    const status = () => ctx.obu("tabStatus", { tabId }, 5000).catch(() => null);
    const quiet = (action, selector, value, extra = {}) => onTab("quietAction", { tabId, action, selector, value, ...extra }, 12_000);
    async function snapshot(limit = 300, textLimit) {
      try { return await quiet("snapshot", null, null, { limit, ...(textLimit !== undefined ? { textLimit } : {}) }); }
      catch (error) {
        if (!/error page/i.test(String(error?.message))) throw error;
        const st = await status();
        return { url: st?.url ?? info.url ?? "", title: st?.title ?? "", visibility: "hidden", readyState: "complete", elements: [], text: "(browser error page: the site did not load)" };
      }
    }
    async function resolve(target, purpose) {
      if (Number.isSafeInteger(target) && target >= 0) return { index: target };
      if (!isLabel(target)) throw new Error(`Pass an element number from the latest tab state or its label text, got ${target}`);
      const first = (await snapshot(600, 0)).elements ?? [];
      try { return pickElement(first, target, purpose); }
      catch (error) {
        if (first.length < 600 || /matches \d+ elements/.test(error.message)) throw error;
        return pickElement((await snapshot(5000, 0)).elements ?? [], target, purpose);
      }
    }
    async function act(action, target, value, purpose = "click") {
      const element = await resolve(target, purpose);
      if (action === "fill" && element.tag === "select") action = "select";
      ctx.dirty.add(binding);
      if (action !== "fill") settleNext = true;
      const result = await quiet(action, element.index, value);
      return result?.clicked || result?.filled || result?.selected || result?.checked ? "ok" : result;
    }
    async function settled(options = {}) {
      const started = Date.now();
      const deadline = started + (options.settleMs ?? 8000);
      await sleep(40);
      let previous = null;
      for (;;) {
        if ((await status())?.status === "loading" && Date.now() < deadline) { await sleep(100); continue; }
        let snap;
        try { snap = await snapshot(options.maxNodes ?? 300); }
        catch (error) { if (Date.now() > deadline || /is closed or no longer/.test(error.message)) throw error; await sleep(150); continue; }
        if (snap.readyState && snap.readyState !== "complete" && Date.now() < Math.min(deadline, started + 2500)) { await sleep(100); continue; }
        const sig = signature(snap);
        if (sig === previous || Date.now() > deadline) return snap;
        previous = sig;
        await sleep(80);
      }
    }
    async function waitUntil(predicate, ms) {
      const deadline = Date.now() + ms;
      await sleep(60);
      for (;;) {
        if ((await status())?.status !== "loading") {
          const next = await snapshot(600, 0).catch(() => null);
          if (next && next.readyState !== "loading" && predicate(next)) return next;
        }
        if (Date.now() > deadline) return null;
        await sleep(150);
      }
    }
    let findMissing = false;
    async function present(spec) {
      if (!findMissing) {
        try { return (await quiet("find", spec.selector ?? null, spec.text ?? null))?.found === true; }
        catch (error) { if (!/Unknown quietAction|No element for/.test(error.message)) throw error; findMissing = true; }
      }
      if (spec.selector != null) {
        try { await quiet("read", spec.selector, null); } catch (error) { if (/No element for/.test(error.message)) return false; throw error; }
        if (spec.text == null) return true;
      }
      return String((await quiet("read", spec.selector ?? null, null))?.text ?? "").toLowerCase().includes(String(spec.text).toLowerCase());
    }
    async function waitFor(target, options = {}) {
      if (isObject(target) && target.text === undefined && target.selector === undefined) { options = target; target = undefined; }
      const spec = typeof target === "string" ? { text: target } : isObject(target) ? target : {};
      const timeout = options.timeout ?? spec.timeout ?? 15_000;
      const gone = Boolean(options.gone ?? spec.gone);
      await attach(tabId).catch(() => {});
      if (spec.text == null && spec.selector == null) {
        await settled({ settleMs: timeout });
        return true;
      }
      const deadline = Date.now() + timeout;
      let last = null;
      for (let delay = 50; ; delay = Math.min(delay * 1.5, 250)) {
        try {
          if (await present(spec) !== gone) return true;
          last = null;
        } catch (error) {
          if (/is closed or no longer|not a valid selector/.test(error.message)) throw error;
          last = error;
        }
        if (Date.now() + delay > deadline) break;
        await sleep(delay);
      }
      const what = spec.selector != null ? `selector ${JSON.stringify(spec.selector)}` : JSON.stringify(spec.text);
      const page = (await status())?.url;
      throw new Error(`tab.waitFor(${what}${gone ? ", gone" : ""}) timed out after ${timeout} ms${page ? ` on ${page}` : ""}${last ? ` (last error: ${last.message})` : ""}`);
    }
    async function pageState(options = {}) {
      let snap = options.settle ? await settled(options) : await snapshot(options.maxNodes ?? 300);
      if (ctx.attached.has(tabId)) snap = { ...snap, visibility: (await status())?.active ? "visible" : "hidden", hasFocus: false };
      ctx.dirty.delete(binding);
      const parts = renderTabParts(tabId, snap, options);
      const previousText = lastText;
      const full = options.full || (lastUrl !== null && lastUrl !== snap.url);
      lastText = snap.text ?? "";
      lastUrl = snap.url;
      const extra = previousText != null && !full ? textChanges(previousText, lastText) : [];
      return ctx.present(key, parts.state, { ...options, full, display: parts.display, extra });
    }
    async function cdpShot(options) {
      return withDebugger(tabId, async () => {
        const maxEdge = options.maxEdge ?? 1280;
        const params = { format: options.format === "png" ? "png" : "jpeg", quality: options.quality ?? 70, captureBeyondViewport: false };
        const metrics = await cdp(tabId, "Page.getLayoutMetrics").catch(() => null);
        const view = metrics?.cssVisualViewport ?? metrics?.visualViewport;
        const dpr = metrics?.contentSize?.width && metrics?.cssContentSize?.width ? metrics.contentSize.width / metrics.cssContentSize.width : 1;
        if (view?.clientWidth && view?.clientHeight) {
          const longest = Math.max(view.clientWidth, view.clientHeight) * dpr;
          if (longest > maxEdge) params.clip = { x: view.pageX ?? 0, y: view.pageY ?? 0, width: view.clientWidth, height: view.clientHeight, scale: maxEdge / longest };
        }
        let bytes = Buffer.from((await cdp(tabId, "Page.captureScreenshot", params)).data, "base64");
        const size = imageSize(bytes);
        if (size && Math.max(size.width, size.height) > maxEdge * 1.05 && params.format === "jpeg") bytes = await resizeJpeg(bytes, maxEdge);
        const mimeType = params.format === "png" ? "image/png" : "image/jpeg";
        if (options.emit === false) return { bytes, mimeType };
        await ctx.emitImage({ bytes, mimeType });
        return ctx.echo({ bytes, mimeType });
      });
    }
    async function visibleWindow() {
      const tab = (await userTabs()).find(t => t.id === tabId) ?? info;
      return tab.active && tab.windowId !== undefined ? { app: BRAVE, title: tab.title ?? "" } : null;
    }
    async function login(options = {}) {
      if (typeof options === "string") options = { item: options };
      const submit = options.submit !== false;
      const timeoutMs = options.timeoutMs ?? 15_000;
      const item = await ctx.resolveItem(options.item);
      const steps = [];
      const stop = new Error("stop");
      let snap = await snapshot(600, 0);
      const done = () => {
        const message = `${steps.join(" · ")}${snap?.url ? ` → ${snap.url}` : ""}`;
        ctx.write(message, "cua.login");
        return ctx.echo(message);
      };
      const fill = async (element, field) => {
        const reply = await ctx.host("fillTabCredential", { tabId, element: element.index, field, item });
        steps.push(`${field} ${reply}`);
        if (!/^filled/.test(reply)) throw stop;
      };
      const press = async afterIndex => {
        const button = findSubmit(snap.elements ?? [], afterIndex);
        if (!button) { steps.push("no submit button found; submit it yourself"); throw stop; }
        await quiet("click", button.index, null);
        steps.push(`clicked "${clip(button.label, 40)}"`);
      };
      const fieldsOf = s => loginFields(s.elements ?? []);
      const advance = async (field, gone) => {
        const url = snap.url;
        await press(field.index);
        return waitUntil(s => s.url !== url || !fieldsOf(s)[gone], Math.min(timeoutMs, 8000));
      };
      ctx.dirty.add(binding);
      settleNext = true;
      try {
        let fields = fieldsOf(snap);
        if (!fields.password && !fields.user && !fields.otp) throw new Error("No login form here (no username, password or code field); read the state");
        if (fields.user) await fill(fields.user, "username");
        if (fields.user && !fields.password && !fields.otp) {
          if (!submit) return done();
          await press(fields.user.index);
          const next = await waitUntil(s => { const f = fieldsOf(s); return f.password || f.otp; }, timeoutMs);
          if (!next) { steps.push("no password field appeared"); throw stop; }
          fields = fieldsOf(snap = next);
        }
        if (fields.password) {
          await fill(fields.password, "password");
          if (!submit) return done();
          const next = await advance(fields.password, "password");
          if (!next) { snap = await snapshot(600, 0).catch(() => snap); steps.push("password field still shown: check the page for an error"); throw stop; }
          fields = fieldsOf(snap = next);
        }
        if (options.totp === true && !fields.otp) {
          const next = await waitUntil(s => fieldsOf(s).otp, timeoutMs);
          if (next) fields = fieldsOf(snap = next);
        }
        if (options.totp !== false && fields.otp && !fields.password) {
          await fill(fields.otp, "totp");
          if (submit) snap = (await advance(fields.otp, "otp")) ?? snap;
        }
        settleNext = false;
        return done();
      } catch (error) {
        if (error === stop) return done();
        throw error;
      }
    }
    binding = Object.freeze({
      kind: "tab",
      id: tabId,
      [inspect.custom]: () => `[tab ${tabId}]`,
      async getAXState(options = {}) {
        const settle = options.settle ?? (options.auto && settleNext);
        settleNext = false;
        return pageState({ ...options, settle });
      },
      async query(options = {}) {
        if (typeof options === "string") options = { text: options };
        const snap = await snapshot(options.maxNodes ?? 2000);
        const needle = String(options.text ?? "").toLowerCase();
        const lines = renderTabParts(tabId, { ...snap, text: "" }, { all: true }).state.split("\n").slice(1);
        const matches = lines.filter(line => /^\d+ /.test(line) && (!needle || line.toLowerCase().includes(needle)) && (!options.role || line.split(" ")[1] === options.role)).slice(0, options.limit ?? 20);
        if (options.emit === false) return matches;
        ctx.write(matches.join("\n") || "(no matches)", "cua.query");
        return ctx.echo(matches);
      },
      async read(selector = null, options = {}) {
        if (isObject(selector)) { options = selector; selector = null; }
        const limit = options.limit ?? 6000, from = options.from ?? 0;
        let result = null, main = false;
        if (selector == null) {
          result = await quiet("read", "main, [role=main], article", null).catch(() => null);
          main = String(result?.text ?? "").trim().length >= 200;
          if (!main) result = await quiet("read", null, null);
        } else result = await quiet("read", selector, null);
        const text = compactText(result?.text ?? "");
        const slice = text.slice(from, from + limit);
        const rest = text.length - from - slice.length;
        const lines = [];
        if (main && from === 0) lines.push('(main content; tab.read("body") for the whole page)');
        lines.push(slice);
        if (rest > 0) lines.push(`… ${rest} more chars: tab.read(${selector == null ? "" : `${JSON.stringify(selector)}, `}{ from: ${from + slice.length} })`);
        if (options.emit === false) return slice;
        ctx.write(lines.join("\n"), "cua.text");
        return ctx.echo(slice);
      },
      click: target => act("click", target),
      fill: (target, value) => act("fill", target, String(value), "fill"),
      select: (target, value) => act("select", target, String(value), "fill"),
      check: (target, checked = true) => act("check", target, checked),
      async fillCredential(target, options = {}) {
        const element = await resolve(target, "fill");
        ctx.dirty.add(binding);
        return ctx.host("fillTabCredential", { tabId, element: element.index, field: options.field ?? "password", item: await ctx.resolveItem(options.item) });
      },
      login,
      waitFor,
      async evaluate(expression) {
        if (await ctx.host("isSealed", { tabId })) throw new Error("evaluate is off for this tab after a credential fill; navigate with tab.goto() first");
        return withDebugger(tabId, async () => {
          const result = await cdp(tabId, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
          if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
          return result?.result?.value;
        });
      },
      async goto(url, options = {}) {
        ctx.dirty.add(binding);
        await ctx.host("unseal", { tabId });
        const timeoutMs = options.timeoutMs ?? 15_000;
        const result = await ctx.obu("navigate", { tabId, url, timeoutMs }, timeoutMs + 3000);
        if (result?.loaded !== false) return "ok";
        ctx.write(`(tab ${tabId} still loading after ${timeoutMs} ms)`, "cua.state");
        return "loading";
      },
      async screenshot(options = {}) {
        const window = options.cdp ? null : await visibleWindow();
        return window ? ctx.capture(window, options) : cdpShot(options);
      },
      async record(options = {}) {
        const window = options.cdp ? null : await visibleWindow();
        if (window) return ctx.recordWindow(window, options);
        const started = await ctx.host("startTabRecording", { tabId, fps: options.fps ?? 8, maxSeconds: options.maxSeconds ?? 120, maxEdge: options.maxEdge ?? 1280, maxMB: options.maxMB ?? 100 });
        return Object.freeze({ id: started.id, path: started.path, stop: () => ctx.host("stopTabRecording", { id: started.id }, 120_000) });
      },
    });
    return { binding, baseline: () => pageState({ full: true, emit: false, baseline: true }) };
  }

  async function findTab(reference) {
    const tabs = await userTabs();
    if (Number.isSafeInteger(reference)) {
      const tab = tabs.find(t => t.id === reference);
      if (!tab) throw closedTab(new Error("No tab with id"), reference);
      return tab;
    }
    if (isObject(reference) && reference.url) {
      const matches = tabs.filter(t => t.url === reference.url);
      if (matches.length !== 1) throw new Error(`${matches.length} tabs have URL ${reference.url}`);
      return matches[0];
    }
    const needle = String(isObject(reference) ? reference.title : reference).toLowerCase();
    const matches = tabs.filter(t => (t.title ?? "").toLowerCase().includes(needle) || (t.url ?? "").toLowerCase().includes(needle));
    if (matches.length === 0) throw new Error(`No tab matches "${needle}"`);
    if (matches.length > 1) throw new Error(`${matches.length} tabs match "${needle}": ${matches.slice(0, 5).map(t => `${t.id} ${clip(t.title, 40)}`).join("; ")}. Pass a tab id.`);
    return matches[0];
  }

  const formatTab = t => `${t.id}${t.active ? "*" : ""} ${clip(t.title, 70)} — ${clip(t.url, 90)}${t.groupTitle ? ` [group ${t.groupTitle}]` : ""}`;

  async function created(url, options) {
    ctx.showDocs();
    if (!url) return bind(await ctx.obu("createTab", {}));
    const timeoutMs = options.timeoutMs ?? 15_000;
    const tab = await ctx.obu("createTab", { url, wait: true, timeoutMs }, timeoutMs + 3000);
    if (tab.loaded === false) ctx.write(`(tab ${tab.id} still loading after ${timeoutMs} ms)`, "cua.state");
    return bind(tab);
  }

  return {
    async getTab(reference, options = {}) {
      ctx.showDocs();
      const info = await findTab(reference);
      const own = new Set(((await ctx.obu("getTabs", {})) ?? []).map(t => t.id));
      if (!own.has(info.id)) await onTab("claimUserTab", { tabId: info.id });
      const { binding } = bind(info);
      if (options.initialState !== false) await binding.getAXState({ full: true, ...options });
      return binding;
    },
    async createTab(url, options = {}) {
      const { binding } = await created(url, options);
      if (options.initialState !== false) await binding.getAXState({ full: true });
      return binding;
    },
    async open(url, options = {}) {
      const { binding, baseline } = await created(url, options);
      if (options.state !== false) await binding.getAXState({ full: true, viewport: options.viewport });
      else ctx.write((await baseline()).split("\n")[0], "cua.state");
      if (options.text) await binding.read(typeof options.text === "string" ? options.text : null);
      if (options.shot) await binding.screenshot(isObject(options.shot) ? options.shot : { maxEdge: 800 });
      return binding;
    },
    async listTabs(options = {}) {
      const tabs = await userTabs();
      if (options.emit === false) return tabs;
      ctx.write(tabs.map(formatTab).join("\n") || "(no tabs)", "cua.state");
      return ctx.echo(tabs);
    },
    async finalize(options = {}) {
      const keep = (options.keep ?? []).map(entry => isObject(entry) ? { tabId: entry.tabId ?? entry.id, status: entry.status ?? "handoff" } : { tabId: entry, status: "handoff" });
      await ctx.obu("finalizeTabs", { keep });
      ctx.forget("tab:");
      for (const binding of [...ctx.dirty]) if (binding.kind === "tab") ctx.dirty.delete(binding);
      ctx.attached.clear();
      return "ok";
    },
  };
}
