import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { diffStates } from "./tree-diff.mjs";
import { clip, compactText, findSubmit, imageSize, loginFields, pickElement, tabRole, textChanges } from "./tab-helpers.mjs";

const textOf = result => (result?.content ?? []).filter(i => i?.type === "text").map(i => i.text ?? "").join("\n");
const imagesOf = result => (result?.content ?? []).filter(i => i?.type === "image" && typeof i.data === "string");
const isObject = v => v !== null && typeof v === "object" && !Array.isArray(v);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const noHandler = error => /No handler registered/.test(String(error?.message ?? error));
const isTarget = v => typeof v === "string" || (isObject(v) && typeof v.text === "string");

const BUNDLED_MODULES = fileURLToPath(new URL("./modules/", import.meta.url));
const MODULE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
export const userModulesDir = (env = process.env) => env.CUA_MODULES_DIR || path.join(os.homedir(), ".local/share/cua/modules");

function shortHref(href, pageUrl) {
  try {
    const u = new URL(href), base = new URL(pageUrl);
    return u.origin === base.origin ? (u.pathname + u.search + u.hash) || "/" : u.href;
  } catch { return href; }
}

export function renderTabParts(tabId, snap, options = {}) {
  const { textLimit = 1000 } = options;
  const head = `Tab ${tabId} "${clip(snap.title, 120)}" ${snap.url} [${snap.visibility ?? "?"}${snap.hasFocus ? ", user focused" : ""}]`;
  const text = clip(snap.text ?? "", textLimit);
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
  const state = [head, ...lines].join("\n");
  const display = [head, ...(text ? [`Text: ${text}`] : []), ...lines].join("\n");
  return { state, display };
}

export function renderTabSnapshot(tabId, snap, options = {}) {
  return renderTabParts(tabId, snap, options).display;
}

function resizeJpeg(bytes, maxEdge) {
  const dir = path.join(os.tmpdir(), `cua-shot-${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "shot.jpg");
  writeFileSync(file, bytes);
  return new Promise(resolve => execFile("/usr/bin/sips", ["-Z", String(maxEdge), file], { timeout: 10_000 }, error => {
    let out = bytes;
    if (!error) { try { out = readFileSync(file); } catch {} }
    rmSync(dir, { recursive: true, force: true });
    resolve(out);
  }));
}

export function createCua({ rpc, output, documentation }) {
  const lastState = new Map();
  const seen = new Set();
  const dirty = new Set();
  const recordings = new Map();
  const caps = {};
  let docsShown = false;
  let ocuTools = null;
  let api;

  const out = () => output();
  const write = (value, id) => out().write(value, id);
  const emitImage = image => out().emitImage(image);

  async function ocu(tool, args, timeoutMs) {
    const result = await rpc(`ocu:${tool}`, args, timeoutMs);
    if (result?.isError) throw new Error(textOf(result) || `${tool} failed`);
    return result;
  }
  async function ocuHas(tool) {
    if (!ocuTools) ocuTools = new Map();
    if (!ocuTools.has(tool)) ocuTools.set(tool, await rpc("ocu:?has", { tool }));
    return ocuTools.get(tool);
  }
  const obu = (method, params, timeoutMs) => rpc(`obu:${method}`, params, timeoutMs);

  function showDocs() {
    if (docsShown || !documentation) return;
    docsShown = true;
    write(documentation, "cua.docs");
  }

  function present(key, text, options = {}) {
    const previous = lastState.get(key);
    lastState.set(key, text);
    const firstLook = !seen.has(key) && !options.auto;
    let shown;
    if (options.full || options.diff === false || previous == null || firstLook) shown = options.display ?? text;
    else {
      const d = diffStates(previous, text);
      shown = d.full ? (options.display ?? d.text) : d.text;
      if (!d.full && options.extra?.length) {
        const untouched = d.stats.added + d.stats.removed + d.stats.changed === 0;
        shown = [untouched ? shown.replace(/^\(no change[^\n]*\)$/m, "(elements unchanged)") : shown, ...options.extra].join("\n");
      }
    }
    if (options.emit !== false) write(shown, "cua.state");
    if (!options.baseline) seen.add(key);
    return shown;
  }

  async function emitScreenshot(result, options) {
    const image = imagesOf(result)[0];
    if (!image) throw new Error(textOf(result) || "No screenshot returned");
    const bytes = Buffer.from(image.data, "base64");
    if (options.emit !== false) await emitImage({ bytes, mimeType: image.mimeType });
    return { bytes, mimeType: image.mimeType, note: textOf(result) };
  }

  function captureArgs(options = {}) {
    const args = {};
    if (options.maxEdge !== undefined) args.max_edge = options.maxEdge;
    if (options.format !== undefined) args.format = options.format;
    if (options.quality !== undefined) args.quality = options.quality;
    return args;
  }

  async function windowCapture(target, options = {}) {
    if (await ocuHas("window_capture")) return emitScreenshot(await ocu("window_capture", { ...target, ...captureArgs(options) }), options);
    if (!target.app) throw new Error("This Open Computer Use build has no window_capture; pass an app");
    return emitScreenshot(await ocu("get_app_state", { app: target.app, include_ax: false }), options);
  }

  async function startRecording(target, options = {}) {
    if (!(await ocuHas("window_record"))) throw new Error("This Open Computer Use build has no window_record tool");
    const args = { action: "start", ...target };
    for (const [k, a] of [["fps", "fps"], ["maxSeconds", "max_seconds"], ["maxMB", "max_mb"], ["maxEdge", "max_edge"], ["path", "path"]]) {
      if (options[k] !== undefined) args[a] = options[k];
    }
    const started = JSON.parse(textOf(await ocu("window_record", args)));
    const recording = Object.freeze({
      id: started.id,
      path: started.path,
      async stop() {
        const stopped = JSON.parse(textOf(await ocu("window_record", { action: "stop", id: started.id }, 60_000)));
        recordings.delete(started.id);
        return stopped;
      },
      async status() { return JSON.parse(textOf(await ocu("window_record", { action: "status", id: started.id }))); },
    });
    recordings.set(started.id, recording);
    return recording;
  }

  async function resolveItem(item) {
    if (item == null || /^[0-9a-f-]{32,36}$/i.test(String(item))) return item ?? null;
    const items = await rpc("host:credentials", { query: String(item), url: null });
    const exact = items.find(i => i.id === String(item));
    if (exact || items.length === 1) return (exact ?? items[0]).id;
    throw new Error(`${items.length} vault items match "${item}"${items.length ? `: ${items.slice(0, 5).map(i => `${i.id} ${i.name}`).join("; ")}` : ""}. Pass item: <id>`);
  }

  function appBinding(app, bindOptions = {}) {
    const pin = {};
    if (bindOptions.windowId !== undefined) pin.window_id = bindOptions.windowId;
    if (bindOptions.windowTitle !== undefined) pin.window_title = bindOptions.windowTitle;
    const target = { app };
    const key = `app:${app}:${bindOptions.windowId ?? bindOptions.windowTitle ?? ""}`;
    const captureTarget = (options = {}) => bindOptions.windowId !== undefined ? { window_id: bindOptions.windowId }
      : { app, ...((options.title ?? bindOptions.windowTitle) ? { title: options.title ?? bindOptions.windowTitle } : {}) };
    let binding;
    const act = async (tool, args) => {
      dirty.add(binding);
      const result = await ocu(tool, { ...target, ...args });
      return textOf(result) || "ok";
    };
    const indexArg = i => {
      if (!Number.isSafeInteger(i) || i < 0) throw new Error(`Element index must be a non-negative integer from the latest state, got ${i}`);
      return String(i);
    };
    const matchLine = m => `${m.element_index ?? m.index} ${m.role ?? ""} ${JSON.stringify(m.title ?? m.text ?? m.value ?? m.description ?? "")}`.trim();
    async function pick(spec) {
      const wanted = typeof spec === "string" ? { text: spec } : spec;
      for (const exact of [true, false]) {
        const parsed = JSON.parse(textOf(await ocu("query", { ...target, ...pin, text: wanted.text, role: wanted.role, exact, limit: 10 })));
        const matches = parsed.matches ?? [];
        if (!matches.length) continue;
        const chosen = wanted.nth !== undefined ? matches[wanted.nth] : matches.length === 1 ? matches[0] : null;
        if (chosen) return Number(chosen.element_index ?? chosen.index);
        throw new Error(`"${wanted.text}" matches ${matches.length} elements: ${matches.slice(0, 6).map(matchLine).join("; ")}. Pass the number or { text, role, nth }`);
      }
      throw new Error(`No element labeled "${wanted.text}"; read the state or app.query("…")`);
    }
    const index = async i => isTarget(i) ? String(await pick(i)) : indexArg(i);
    binding = Object.freeze({
      kind: "app",
      name: app,
      async getAXState(options = {}) {
        if (!isObject(options)) throw new Error("getAXState expects an options object");
        const args = { ...target, ...pin, include_screenshot: Boolean(options.screenshot) };
        if (options.windowPlacement !== undefined) args.window_placement = options.windowPlacement;
        if (options.textLimit !== undefined) args.text_limit = options.textLimit;
        if (options.maxNodes !== undefined) args.max_tree_nodes = options.maxNodes;
        if (options.maxDepth !== undefined) args.max_tree_depth = options.maxDepth;
        const result = await ocu("get_app_state", args);
        dirty.delete(binding);
        const shown = present(key, textOf(result), options);
        if (options.screenshot) await emitScreenshot(result, options);
        return shown;
      },
      state(options) { return binding.getAXState(options); },
      async query(options = {}) {
        if (typeof options === "string") options = { text: options };
        const result = await ocu("query", { ...target, ...pin, text: options.text, role: options.role, exact: options.exact, limit: options.limit, max_nodes: options.maxNodes });
        const parsed = JSON.parse(textOf(result));
        if (options.emit !== false) write(parsed.matches.map(matchLine).join("\n") || "(no matches)", "cua.query");
        return parsed;
      },
      async click(targetOrIndex, options = {}) {
        const args = Array.isArray(targetOrIndex) ? { x: targetOrIndex[0], y: targetOrIndex[1] }
          : isObject(targetOrIndex) && !isTarget(targetOrIndex) ? { x: targetOrIndex.x, y: targetOrIndex.y } : { element_index: await index(targetOrIndex) };
        if (options.button) args.mouse_button = options.button;
        if (options.mouseButton) args.mouse_button = options.mouseButton;
        if (options.count ?? options.clickCount) args.click_count = options.count ?? options.clickCount;
        return act("click", args);
      },
      setValue: async (i, value) => act("set_value", { element_index: await index(i), value: String(value) }),
      typeText: async (text, options = {}) => act("type_text", { text: String(text), ...(options.element !== undefined ? { element_index: await index(options.element) } : {}) }),
      pressKey: (key) => act("press_key", { key }),
      scroll: async (i, direction = "down", pages = 1) => act("scroll", { element_index: await index(i), direction, pages }),
      drag: (from, to) => act("drag", { from_x: from[0], from_y: from[1], to_x: to[0], to_y: to[1] }),
      selectText: async (i, text, options = {}) => act("select_text", { element_index: await index(i), text, prefix: options.prefix, suffix: options.suffix, selection: options.selection }),
      performSecondaryAction: async (i, action) => act("perform_secondary_action", { element_index: await index(i), action }),
      screenshot: (options = {}) => windowCapture(captureTarget(options), options),
      getScreenshot(options) { return binding.screenshot(options); },
      record: (options = {}) => startRecording(captureTarget(options), options),
      async fillCredential(i, options = {}) {
        indexArg(i);
        dirty.add(binding);
        return rpc("host:fillAppCredential", { app, element: i, windowId: bindOptions.windowId, field: options.field ?? "password", item: await resolveItem(options.item) });
      },
    });
    return binding;
  }

  async function sessionTabIds() {
    const tabs = await obu("getTabs", {});
    return new Set((tabs ?? []).map(t => t.id));
  }

  async function userTabs() { return (await obu("getUserTabs", {})) ?? []; }

  async function withDebugger(tabId, fn) {
    await obu("attach", { tabId });
    await obu("executeCdp", { target: { tabId }, method: "Emulation.setFocusEmulationEnabled", commandParams: { enabled: true } }).catch(() => {});
    await obu("executeCdp", { target: { tabId }, method: "Page.setWebLifecycleState", commandParams: { state: "active" } }).catch(() => {});
    try { return await fn(); } finally { await obu("detach", { tabId }).catch(() => {}); }
  }
  const cdp = (tabId, method, commandParams = {}, timeoutMs) =>
    obu("executeCdp", { target: { tabId }, method, commandParams, ...(timeoutMs ? { timeoutMs } : {}) }, (timeoutMs ?? 15_000) + 2_000);

  async function tabStatus(tabId) {
    if (caps.status === false) return null;
    try { const st = await obu("tabStatus", { tabId }, 5000); caps.status = true; return st; }
    catch (error) { if (noHandler(error)) { caps.status = false; return null; } throw error; }
  }

  function tabBinding(info) {
    const tabId = info.id;
    const key = `tab:${tabId}`;
    let binding;
    let lastText = null;
    let lastUrl = null;
    let settleNext = false;
    const quiet = (action, selector, value, extra = {}) => obu("quietAction", { tabId, action, selector, value, ...extra }, 12_000);
    const snapshot = async (limit = 300, textLimit) => {
      try { return await quiet("snapshot", null, null, { limit, ...(textLimit !== undefined ? { textLimit } : {}) }); }
      catch (error) {
        if (!/error page/i.test(String(error?.message))) throw error;
        const st = await tabStatus(tabId).catch(() => null);
        return { url: st?.url ?? info.url ?? "", title: st?.title ?? "", visibility: "hidden", readyState: "complete", elements: [], text: "(browser error page: the site did not load)" };
      }
    };
    async function resolve(target, purpose) {
      if (Number.isSafeInteger(target) && target >= 0) return { index: target };
      if (isTarget(target)) {
        const first = (await snapshot(600, 0)).elements ?? [];
        try { return pickElement(first, target, purpose); }
        catch (error) {
          if (first.length < 600 || /matches \d+ elements/.test(error.message)) throw error;
          return pickElement((await snapshot(5000, 0)).elements ?? [], target, purpose);
        }
      }
      throw new Error(`Pass an element number from the latest tab state or its label text, got ${target}`);
    }
    const act = async (action, target, value, purpose = "click") => {
      const element = await resolve(target, purpose);
      if (action === "fill" && element.tag === "select") action = "select";
      dirty.add(binding);
      if (action !== "fill") settleNext = true;
      const result = await quiet(action, element.index, value);
      return result?.clicked || result?.filled || result?.selected || result?.checked ? "ok" : result;
    };
    const signature = snap => JSON.stringify([snap.url, snap.title, (snap.elements ?? []).map(e => [e.index, e.label, e.value, e.checked, e.filled, e.visible]), snap.text]);
    async function settled(options = {}) {
      const started = Date.now();
      const deadline = started + (options.settleMs ?? 8000);
      await sleep(60);
      let previous = null, snap = null;
      for (;;) {
        const st = await tabStatus(tabId).catch(() => null);
        if (st?.status === "loading" && Date.now() < deadline) { await sleep(100); continue; }
        try { snap = await snapshot(options.maxNodes ?? 300); }
        catch (error) { if (Date.now() > deadline) throw error; await sleep(150); continue; }
        if (snap.readyState && snap.readyState !== "complete" && Date.now() < Math.min(deadline, started + 2500)) { await sleep(100); continue; }
        const sig = signature(snap);
        if (sig === previous || Date.now() > deadline) return snap;
        previous = sig;
        await sleep(120);
      }
    }
    async function current() {
      const tabs = await userTabs();
      return tabs.find(t => t.id === tabId) ?? info;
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
        const result = await cdp(tabId, "Page.captureScreenshot", params);
        let bytes = Buffer.from(result.data, "base64");
        const size = imageSize(bytes);
        if (size && Math.max(size.width, size.height) > maxEdge * 1.05 && params.format === "jpeg") bytes = await resizeJpeg(bytes, maxEdge);
        const mimeType = params.format === "png" ? "image/png" : "image/jpeg";
        if (options.emit !== false) await emitImage({ bytes, mimeType });
        return { bytes, mimeType };
      });
    }
    async function navigateLegacy(url, options) {
      return withDebugger(tabId, async () => {
        await cdp(tabId, "Page.enable");
        await cdp(tabId, "Page.navigate", { url }, options.timeoutMs ?? 15_000);
        const deadline = Date.now() + (options.timeoutMs ?? 15_000);
        while (Date.now() < deadline) {
          const state = await cdp(tabId, "Runtime.evaluate", { expression: "document.readyState", returnByValue: true }).catch(() => null);
          if (state?.result?.value === "complete" || (options.waitUntil === "domcontentloaded" && state?.result?.value === "interactive")) break;
          await sleep(100);
        }
        return "ok";
      });
    }
    async function pageState(options = {}) {
      const snap = options.settle ? await settled(options) : await snapshot(options.maxNodes ?? 300);
      dirty.delete(binding);
      const parts = renderTabParts(tabId, snap, options);
      const previousText = lastText;
      const navigated = lastUrl !== null && lastUrl !== snap.url;
      lastText = snap.text ?? "";
      lastUrl = snap.url;
      const full = options.full || navigated;
      const extra = previousText != null && !full ? textChanges(previousText, snap.text ?? "") : [];
      return { snap, shown: present(key, parts.state, { ...options, full, display: parts.display, extra }) };
    }
    binding = Object.freeze({
      kind: "tab",
      id: tabId,
      async getAXState(options = {}) {
        const settle = options.settle ?? (options.auto && settleNext);
        settleNext = false;
        return (await pageState({ ...options, settle })).shown;
      },
      state(options) { return binding.getAXState(options); },
      async query(options = {}) {
        if (typeof options === "string") options = { text: options };
        const snap = await snapshot(options.maxNodes ?? 2000);
        const needle = String(options.text ?? "").toLowerCase();
        const lines = renderTabParts(tabId, { ...snap, text: "" }, { all: true }).state.split("\n").slice(1);
        const matches = lines.filter(line => /^\d+ /.test(line) && (!needle || line.toLowerCase().includes(needle)) && (!options.role || line.split(" ")[1] === options.role)).slice(0, options.limit ?? 20);
        if (options.emit !== false) write(matches.join("\n") || "(no matches)", "cua.query");
        return matches;
      },
      async text(selector = null, options = {}) {
        const result = await quiet("read", selector ?? null, null);
        const text = String(result?.text ?? "").slice(0, options.limit ?? 20_000);
        if (options.emit !== false) write(text, "cua.text");
        return text;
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
        if (options.emit !== false) write(lines.join("\n"), "cua.text");
        return slice;
      },
      click: (target) => act("click", target),
      setValue: (target, value) => act("fill", target, String(value), "fill"),
      fill: (target, value) => act("fill", target, String(value), "fill"),
      select: (target, value) => act("select", target, String(value), "fill"),
      check: (target, checked = true) => act("check", target, checked),
      async fillCredential(target, options = {}) {
        const element = await resolve(target, "fill");
        dirty.add(binding);
        return rpc("host:fillTabCredential", { tabId, element: element.index, field: options.field ?? "password", item: await resolveItem(options.item) });
      },
      async login(options = {}) {
        if (typeof options === "string") options = { item: options };
        const submit = options.submit !== false;
        const timeoutMs = options.timeoutMs ?? 15_000;
        const item = await resolveItem(options.item);
        const steps = [];
        const look = () => snapshot(600, 0);
        let snap = await look();
        const stop = new Error("stop");
        const done = () => {
          const message = `${steps.join(" · ")}${snap?.url ? ` → ${snap.url}` : ""}`;
          write(message, "cua.login");
          return message;
        };
        const fill = async (element, field) => {
          const reply = await rpc("host:fillTabCredential", { tabId, element: element.index, field, item });
          steps.push(`${field} ${reply}`);
          if (!/^filled/.test(reply)) throw stop;
        };
        const press = async afterIndex => {
          const button = findSubmit(snap.elements ?? [], afterIndex);
          if (!button) { steps.push("no submit button found; submit it yourself"); throw stop; }
          await quiet("click", button.index, null);
          steps.push(`clicked "${clip(button.label, 40)}"`);
        };
        const waitFor = async (predicate, ms = timeoutMs) => {
          const deadline = Date.now() + ms;
          await sleep(60);
          for (;;) {
            const st = await tabStatus(tabId).catch(() => null);
            if (st?.status !== "loading") {
              const next = await look().catch(() => null);
              if (next && next.readyState !== "loading" && predicate(next)) return next;
            }
            if (Date.now() > deadline) return null;
            await sleep(150);
          }
        };
        dirty.add(binding);
        settleNext = true;
        try {
          let fields = loginFields(snap.elements ?? []);
          if (!fields.password && !fields.user && !fields.otp) throw new Error("No login form here (no username, password or code field); read the state");
          if (fields.user) await fill(fields.user, "username");
          if (fields.user && !fields.password && !fields.otp) {
            if (!submit) return done();
            await press(fields.user.index);
            const next = await waitFor(s => { const f = loginFields(s.elements ?? []); return f.password || f.otp; });
            if (!next) { steps.push("no password field appeared"); throw stop; }
            snap = next;
            fields = loginFields(snap.elements ?? []);
          }
          if (fields.password) {
            await fill(fields.password, "password");
            if (!submit) return done();
            const url = snap.url;
            await press(fields.password.index);
            const next = await waitFor(s => s.url !== url || !loginFields(s.elements ?? []).password, Math.min(timeoutMs, 8000));
            if (!next) { snap = await look().catch(() => snap); steps.push("password field still shown: check the page for an error"); throw stop; }
            snap = next;
            fields = loginFields(snap.elements ?? []);
          }
          if (options.totp !== false && !fields.otp && options.totp === true) {
            const next = await waitFor(s => loginFields(s.elements ?? []).otp);
            if (next) { snap = next; fields = loginFields(snap.elements ?? []); }
          }
          if (options.totp !== false && fields.otp && !fields.password) {
            await fill(fields.otp, "totp");
            if (submit) {
              const url = snap.url;
              await press(fields.otp.index);
              snap = (await waitFor(s => s.url !== url || !loginFields(s.elements ?? []).otp, Math.min(timeoutMs, 8000))) ?? snap;
            }
          }
          settleNext = false;
          return done();
        } catch (error) {
          if (error === stop) return done();
          throw error;
        }
      },
      async evaluate(expression) {
        if (await rpc("host:isSealed", { tabId })) throw new Error("evaluate is off for this tab after a credential fill; navigate with tab.goto() first");
        return withDebugger(tabId, async () => {
          const result = await cdp(tabId, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
          if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
          return result?.result?.value;
        });
      },
      async goto(url, options = {}) {
        dirty.add(binding);
        await rpc("host:unseal", { tabId });
        if (caps.navigate !== false) {
          try {
            const timeoutMs = options.timeoutMs ?? 15_000;
            const result = await obu("navigate", { tabId, url, timeoutMs }, timeoutMs + 3000);
            caps.navigate = true;
            if (result?.loaded === false) { write(`(tab ${tabId} still loading after ${timeoutMs} ms)`, "cua.state"); return "loading"; }
            return "ok";
          } catch (error) {
            if (!noHandler(error)) throw error;
            caps.navigate = false;
          }
        }
        return navigateLegacy(url, options);
      },
      async screenshot(options = {}) {
        const tab = await current();
        if (tab.active && tab.windowId !== undefined && options.cdp !== true) {
          return windowCapture({ app: "com.brave.Browser", title: tab.title ?? "" }, options);
        }
        return cdpShot(options);
      },
      getScreenshot(options) { return binding.screenshot(options); },
      async record(options = {}) {
        const tab = await current();
        if (tab.active && options.cdp !== true) return startRecording({ app: "com.brave.Browser", title: tab.title ?? "" }, options);
        const started = await rpc("host:startTabRecording", { tabId, fps: options.fps ?? 8, maxSeconds: options.maxSeconds ?? 120, maxEdge: options.maxEdge ?? 1280, maxMB: options.maxMB ?? 100 });
        const recording = Object.freeze({
          id: started.id,
          path: started.path,
          async stop() { recordings.delete(started.id); return rpc("host:stopTabRecording", { id: started.id }, 120_000); },
          async status() { return (await rpc("host:listTabRecordings", {})).find(r => r.id === started.id) ?? null; },
        });
        recordings.set(started.id, recording);
        return recording;
      },
      async __baseline() { await pageState({ full: true, emit: false, baseline: true }); },
    });
    return binding;
  }

  async function findTab(reference) {
    const tabs = await userTabs();
    if (Number.isSafeInteger(reference)) return tabs.find(t => t.id === reference) ?? { id: reference };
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

  function moduleFile(name) {
    if (!MODULE_NAME.test(String(name))) throw new Error("Module names are letters, digits, - and _");
    for (const dir of [userModulesDir(), BUNDLED_MODULES]) {
      const file = path.join(dir, `${name}.mjs`);
      if (existsSync(file)) return file;
    }
    throw new Error(`No cua module "${name}"; cua.modules() lists them`);
  }

  api = {
    async getState(options = {}) {
      showDocs();
      const [apps, tabs, errors] = [[], [], []];
      const appsResult = await ocu("list_apps", {}).catch(error => { errors.push(`apps: ${error.message}`); return null; });
      if (appsResult) apps.push(...textOf(appsResult).split("\n").filter(Boolean));
      const tabList = await userTabs().catch(error => { errors.push(`tabs: ${error.message}`); return []; });
      tabs.push(...tabList);
      if (options.emit !== false) {
        write(["Apps:", ...apps.map(a => "  " + a), `Tabs (* = visible in its window):`, ...tabs.slice(0, options.maxTabs ?? 40).map(t => "  " + formatTab(t)), ...(errors.length ? ["Errors:", ...errors.map(e => "  " + e)] : [])].join("\n"), "cua.state");
      }
      return { apps, tabs, errors };
    },
    async listApps(options = {}) {
      const lines = textOf(await ocu("list_apps", {})).split("\n").filter(Boolean);
      if (options.emit !== false) write(lines.join("\n"), "cua.state");
      return lines;
    },
    async listTabs(options = {}) {
      const tabs = await userTabs();
      if (options.emit !== false) write(tabs.map(formatTab).join("\n") || "(no tabs)", "cua.state");
      return tabs;
    },
    async listWindows(app, options = {}) {
      const text = textOf(await ocu("window_list", app ? { app } : {}));
      if (options.emit !== false) write(text, "cua.state");
      return text;
    },
    async getApp(app, options = {}) {
      if (typeof app !== "string" || !app.trim()) throw new Error("getApp requires an app name or bundle ID");
      showDocs();
      const binding = appBinding(app, options);
      const pinned = options.windowId !== undefined || options.windowTitle !== undefined;
      if (options.initialState !== false || pinned) await binding.getAXState({ full: true, emit: options.initialState !== false });
      return binding;
    },
    async getTab(reference, options = {}) {
      showDocs();
      const info = await findTab(reference);
      if (!(await sessionTabIds()).has(info.id)) await obu("claimUserTab", { tabId: info.id });
      const binding = tabBinding(info);
      if (options.initialState !== false) await binding.getAXState({ full: true, ...options });
      return binding;
    },
    async createTab(url, options = {}) {
      showDocs();
      const timeoutMs = options.timeoutMs ?? 15_000;
      let binding = null;
      if (url && caps.createWithUrl !== false) {
        const created = await obu("createTab", { url, wait: true, timeoutMs }, timeoutMs + 3000);
        binding = tabBinding(created);
        if (created.loaded === undefined) { caps.createWithUrl = false; await binding.goto(url, options); }
        else {
          caps.createWithUrl = true;
          if (created.loaded === false) write(`(tab ${created.id} still loading after ${timeoutMs} ms)`, "cua.state");
        }
      } else {
        binding = tabBinding(await obu("createTab", {}));
        if (url) await binding.goto(url, options);
      }
      if (options.initialState !== false) await binding.getAXState({ full: true });
      return binding;
    },
    async open(url, options = {}) {
      const tab = await api.createTab(url, { ...options, initialState: false });
      if (options.state !== false) await tab.getAXState({ full: true, viewport: options.viewport });
      else {
        await tab.__baseline();
        write(lastState.get(`tab:${tab.id}`)?.split("\n")[0] ?? `Tab ${tab.id}`, "cua.state");
      }
      if (options.text) await tab.read(typeof options.text === "string" ? options.text : null);
      if (options.shot) await tab.screenshot(isObject(options.shot) ? options.shot : { maxEdge: 800 });
      return tab;
    },
    async screenshot(target = {}, options = {}) {
      if (target?.kind === "app" || target?.kind === "tab") return target.screenshot(options);
      if (target.tab !== undefined) return (await api.getTab(target.tab, { initialState: false })).screenshot({ ...options, ...target });
      const args = {};
      if (target.windowId !== undefined || target.window_id !== undefined) args.window_id = target.windowId ?? target.window_id;
      if (target.app) args.app = target.app;
      if (target.title) args.title = target.title;
      return windowCapture(args, { ...target, ...options });
    },
    async record(target = {}, options = {}) {
      if (target?.kind === "app" || target?.kind === "tab") return target.record(options);
      if (target.tab !== undefined) return (await api.getTab(target.tab, { initialState: false })).record({ ...options, ...target });
      const args = {};
      if (target.windowId !== undefined || target.window_id !== undefined) args.window_id = target.windowId ?? target.window_id;
      if (target.app) args.app = target.app;
      if (target.title) args.title = target.title;
      return startRecording(args, { ...target, ...options });
    },
    async finalize(options = {}) {
      const keep = (options.keep ?? []).map(entry => typeof entry === "object" ? { tabId: entry.tabId ?? entry.id, status: entry.status ?? "handoff" } : { tabId: entry, status: "handoff" });
      const result = await obu("finalizeTabs", { keep });
      for (const key of [...lastState.keys()]) if (key.startsWith("tab:")) { lastState.delete(key); seen.delete(key); }
      return result;
    },
    async credentials(query, options = {}) {
      const items = await rpc("host:credentials", { query: query ?? null, url: options.url ?? null });
      if (options.emit !== false) write(items.map(i => `${i.id} ${i.name}${i.uris?.length ? ` — ${i.uris.slice(0, 3).join(", ")}` : ""}${i.has_totp ? " [totp]" : ""}`).join("\n") || "(no matching vault items)", "cua.credentials");
      return items;
    },
    async stopRecording(id) {
      if (String(id).startsWith("tab-")) { recordings.delete(id); return rpc("host:stopTabRecording", { id }, 120_000); }
      const stopped = JSON.parse(textOf(await ocu("window_record", { action: "stop", id }, 60_000)));
      recordings.delete(id);
      return stopped;
    },
    async recordings() {
      const windows = JSON.parse(textOf(await ocu("window_record", { action: "list" })));
      const tabs = await rpc("host:listTabRecordings", {});
      return Array.isArray(windows) ? [...windows, ...tabs] : { windows, tabs };
    },
    async use(name) {
      const file = moduleFile(name);
      const mod = await import(`${pathToFileURL(file).href}?v=${statSync(file).mtimeMs}`);
      return typeof mod.default === "function" ? await mod.default(api) : (mod.default ?? mod);
    },
    modules(options = {}) {
      const found = new Map();
      for (const dir of [userModulesDir(), BUNDLED_MODULES]) {
        let files = [];
        try { files = readdirSync(dir).filter(f => f.endsWith(".mjs")); } catch {}
        for (const f of files) {
          const name = f.slice(0, -4);
          if (found.has(name) || !MODULE_NAME.test(name)) continue;
          const quoted = /export const description\s*=\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/s.exec(readFileSync(path.join(dir, f), "utf8"))?.[2] ?? "";
          const description = quoted.replace(/\\(.)/g, "$1");
          found.set(name, description);
        }
      }
      const list = [...found].map(([name, description]) => ({ name, description }));
      if (options.emit !== false) write(list.map(m => `${m.name}: ${m.description}`).join("\n") || "(no modules)", "cua.modules");
      return list;
    },
    saveModule(name, source) {
      if (!MODULE_NAME.test(String(name))) throw new Error("Module names are letters, digits, - and _");
      const dir = userModulesDir();
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${name}.mjs`);
      writeFileSync(file, String(source));
      return file;
    },
    sleep,
    async waitFor(predicate, { timeout = 10_000, interval = 200 } = {}) {
      const deadline = Date.now() + timeout;
      for (;;) {
        const value = await predicate();
        if (value) return value;
        if (Date.now() > deadline) throw new Error(`waitFor timed out after ${timeout} ms`);
        await sleep(interval);
      }
    },
    rewriteDocumentation() { docsShown = false; showDocs(); },
    async __flushDirty() {
      for (const binding of [...dirty]) {
        dirty.delete(binding);
        try { await binding.getAXState({ auto: true }); } catch (error) { write(`(state after actions on ${binding.kind} ${binding.name ?? binding.id} unavailable: ${error.message})`, "cua.state"); }
      }
    },
  };
  return Object.freeze(api);
}
