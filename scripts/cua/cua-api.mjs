// The `cua` object the model drives inside the REPL. One element-index model for apps and
// tabs: every state read returns numbered elements; actions take those numbers; repeated reads
// of the same target return a diff. Runs in the worker; all I/O goes through rpc().
import { diffStates } from "./tree-diff.mjs";

const textOf = result => (result?.content ?? []).filter(i => i?.type === "text").map(i => i.text ?? "").join("\n");
const imagesOf = result => (result?.content ?? []).filter(i => i?.type === "image" && typeof i.data === "string");
const isObject = v => v !== null && typeof v === "object" && !Array.isArray(v);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const ROLE_BY_TAG = { a: "link", button: "button", select: "combobox", textarea: "textbox" };
const ROLE_BY_TYPE = { checkbox: "checkbox", radio: "radio", submit: "button", button: "button", reset: "button", range: "slider", file: "file", search: "searchbox" };

function clip(value, n) {
  const s = String(value ?? "").replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

function shortHref(href, pageUrl) {
  try {
    const u = new URL(href), base = new URL(pageUrl);
    return u.origin === base.origin ? (u.pathname + u.search + u.hash) || "/" : u.href;
  } catch { return href; }
}

/** Render an Open Browser Use quiet snapshot as numbered elements, like app AX state. */
export function renderTabSnapshot(tabId, snap, options = {}) {
  const { textLimit = 1500 } = options;
  const head = [`Tab ${tabId} "${clip(snap.title, 120)}" ${snap.url} [${snap.visibility ?? "?"}${snap.hasFocus ? ", user focused" : ""}]`];
  const text = clip(snap.text ?? "", textLimit);
  if (text) head.push(`Text: ${text}`);
  const all = snap.elements ?? [];
  const shownElements = all.filter(e => options.all || (e.visible !== false && (!options.viewport || e.inViewport !== false)));
  const omitted = all.length - shownElements.length;
  const lines = shownElements.map(e => {
    const role = e.tag === "input" ? (ROLE_BY_TYPE[e.type] ?? "textbox") : (ROLE_BY_TAG[e.tag] ?? e.tag);
    let line = `${e.index} ${role}`;
    if (e.label && !(e.tag === "input" && String(e.type ?? "").toLowerCase() === "password" && e.value !== undefined && e.label === String(e.value).trim().slice(0, 120))) line += ` "${clip(e.label, 80)}"`;
    const secret = e.tag === "input" && String(e.type ?? "").toLowerCase() === "password";
    if (secret) line += e.filled || (e.value !== undefined && e.value !== "") ? " (password, filled)" : " (password)";
    else if (e.value !== undefined && e.value !== "" && role !== "button") line += ` value="${clip(e.value, 80)}"`;
    if (e.checked !== undefined) line += e.checked ? " checked" : " unchecked";
    if (e.href) line += ` → ${clip(shortHref(e.href, snap.url), 80)}`;
    if (e.visible === false) line += " (hidden)";
    return line;
  });
  if (omitted) lines.push(`(${omitted} ${options.viewport ? "off-screen or hidden" : "hidden"} elements omitted; getAXState({ all: true }) shows them)`);
  return [...head, ...lines].join("\n");
}

export function createCua({ rpc, output, documentation }) {
  const lastState = new Map();   // target key -> last full state text
  const dirty = new Set();       // bindings acted on since their last state read
  const recordings = new Map();
  let docsShown = false;
  let ocuTools = null;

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
    // Store the full state; show a diff unless asked for the full tree.
    const previous = lastState.get(key);
    lastState.set(key, text);
    const shown = options.full || options.diff === false ? text : diffStates(previous, text).text;
    if (options.emit !== false) write(shown, "cua.state");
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

  // ---------------------------------------------------------------- apps
  function appBinding(app, bindOptions = {}) {
    // Window pinning follows the native lane: get_app_state(window_id|window_title) makes later
    // actions for that app stay on that window; actions themselves take only the app.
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
        const result = await ocu("query", { ...target, text: options.text, role: options.role, exact: options.exact, limit: options.limit, max_nodes: options.maxNodes });
        const parsed = JSON.parse(textOf(result));
        if (options.emit !== false) {
          write(parsed.matches.map(m => `${m.element_index ?? m.index} ${m.role ?? ""} ${JSON.stringify(m.title ?? m.text ?? m.description ?? "")}`.trim()).join("\n") || "(no matches)", "cua.query");
        }
        return parsed;
      },
      click(targetOrIndex, options = {}) {
        const args = Array.isArray(targetOrIndex) ? { x: targetOrIndex[0], y: targetOrIndex[1] }
          : isObject(targetOrIndex) ? { x: targetOrIndex.x, y: targetOrIndex.y } : { element_index: indexArg(targetOrIndex) };
        if (options.button) args.mouse_button = options.button;
        if (options.mouseButton) args.mouse_button = options.mouseButton;
        if (options.count ?? options.clickCount) args.click_count = options.count ?? options.clickCount;
        return act("click", args);
      },
      setValue: (i, value) => act("set_value", { element_index: indexArg(i), value: String(value) }),
      typeText: (text, options = {}) => act("type_text", { text: String(text), ...(options.element !== undefined ? { element_index: indexArg(options.element) } : {}) }),
      pressKey: (key) => act("press_key", { key }),
      scroll: (i, direction = "down", pages = 1) => act("scroll", { element_index: indexArg(i), direction, pages }),
      drag: (from, to) => act("drag", { from_x: from[0], from_y: from[1], to_x: to[0], to_y: to[1] }),
      selectText: (i, text, options = {}) => act("select_text", { element_index: indexArg(i), text, prefix: options.prefix, suffix: options.suffix, selection: options.selection }),
      performSecondaryAction: (i, action) => act("perform_secondary_action", { element_index: indexArg(i), action }),
      screenshot: (options = {}) => windowCapture(captureTarget(options), options),
      getScreenshot(options) { return binding.screenshot(options); },
      record: (options = {}) => startRecording(captureTarget(options), options),
      async fillCredential(i, options = {}) {
        indexArg(i);
        dirty.add(binding);
        return rpc("host:fillAppCredential", { app, element: i, windowId: bindOptions.windowId, field: options.field ?? "password", item: options.item ?? null });
      },
    });
    return binding;
  }

  // ---------------------------------------------------------------- tabs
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

  function tabBinding(info) {
    const tabId = info.id;
    const key = `tab:${tabId}`;
    let binding;
    const quiet = async (action, selector, value, extra = {}) => {
      const result = await obu("quietAction", { tabId, action, selector, value, ...extra });
      return result;
    };
    const act = async (action, i, value) => {
      if (!Number.isSafeInteger(i) || i < 0) throw new Error(`Element index must be a non-negative integer from the latest tab state, got ${i}`);
      dirty.add(binding);
      const result = await quiet(action, i, value);
      return result?.clicked || result?.filled || result?.selected || result?.checked ? "ok" : result;
    };
    async function current() {
      const tabs = await userTabs();
      return tabs.find(t => t.id === tabId) ?? info;
    }
    binding = Object.freeze({
      kind: "tab",
      id: tabId,
      async getAXState(options = {}) {
        const snap = await quiet("snapshot", null, null, { limit: options.maxNodes ?? 300 });
        dirty.delete(binding);
        return present(key, renderTabSnapshot(tabId, snap, options), options);
      },
      state(options) { return binding.getAXState(options); },
      async query(options = {}) {
        if (typeof options === "string") options = { text: options };
        const snap = await quiet("snapshot", null, null, { limit: options.maxNodes ?? 2000 });
        const needle = String(options.text ?? "").toLowerCase();
        const lines = renderTabSnapshot(tabId, { ...snap, text: "" }, { all: true }).split("\n").slice(1);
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
      click: (i) => act("click", i),
      setValue: (i, value) => act("fill", i, String(value)),
      fill: (i, value) => act("fill", i, String(value)),
      select: (i, value) => act("select", i, String(value)),
      check: (i, checked = true) => act("check", i, checked),
      async fillCredential(i, options = {}) {
        if (!Number.isSafeInteger(i) || i < 0) throw new Error(`Element index must be a non-negative integer from the latest tab state, got ${i}`);
        dirty.add(binding);
        return rpc("host:fillTabCredential", { tabId, element: i, field: options.field ?? "password", item: options.item ?? null });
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
      },
      async screenshot(options = {}) {
        const tab = await current();
        if (tab.active && tab.windowId !== undefined && options.cdp !== true) {
          // Visible in its window: capture that Brave window without touching the tab.
          const shot = await windowCapture({ app: "com.brave.Browser", title: tab.title ?? "" }, options);
          return shot;
        }
        return withDebugger(tabId, async () => {
          const result = await cdp(tabId, "Page.captureScreenshot", { format: options.format === "png" ? "png" : "jpeg", quality: options.quality ?? 70, captureBeyondViewport: false });
          const bytes = Buffer.from(result.data, "base64");
          const mimeType = options.format === "png" ? "image/png" : "image/jpeg";
          if (options.emit !== false) await emitImage({ bytes, mimeType });
          return { bytes, mimeType };
        });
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

  const api = {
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
      const created = await obu("createTab", {});
      const binding = tabBinding(created);
      if (url) await binding.goto(url, options);
      if (options.initialState !== false) await binding.getAXState({ full: true });
      return binding;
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
      for (const key of [...lastState.keys()]) if (key.startsWith("tab:")) lastState.delete(key);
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
    /** Called by the kernel after each cua call: show the state of targets acted on but not re-read. */
    async __flushDirty() {
      for (const binding of [...dirty]) {
        dirty.delete(binding);
        try { await binding.getAXState(); } catch (error) { write(`(state after actions on ${binding.kind} ${binding.name ?? binding.id} unavailable: ${error.message})`, "cua.state"); }
      }
    },
  };
  return Object.freeze(api);
}
