import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createApps } from "./app.mjs";
import { createTabs } from "./tab.mjs";
import { diffStates } from "./tree-diff.mjs";
import { imageSize, imagesOf, pick, sleep, textOf, waitBudget } from "./util.mjs";

const BUNDLED_MODULES = fileURLToPath(new URL("./modules/", import.meta.url));
const MODULE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const userModulesDir = () => process.env.CUA_MODULES_DIR || path.join(os.homedir(), ".local/share/cua/modules");

function checkModuleName(name) {
  if (!MODULE_NAME.test(String(name))) throw new Error("Module names are letters, digits, - and _");
}

function windowTarget(target) {
  return { ...pick(target, ["app", "title", ["windowId", "window_id"], "window_id"]) };
}

export function createCua({ rpc, output, documentation, budget = () => Infinity }) {
  const lastState = new Map();
  const seen = new Set();
  const dirty = new Set();
  const attached = new Set();
  const shots = new Map();
  let docsShown = false;

  const write = (value, id) => output().write(value, id);
  const echo = value => { output().echoed?.add(value); return value; };

  function present(key, text, options = {}) {
    const previous = lastState.get(key);
    lastState.set(key, text);
    let shown = options.display ?? text;
    if (!options.full && previous != null && (seen.has(key) || options.auto)) {
      const d = diffStates(previous, text);
      shown = d.full ? shown : d.text;
      if (!d.full && options.extra?.length) {
        const untouched = d.stats.added + d.stats.removed + d.stats.changed === 0;
        shown = [untouched ? shown.replace(/^\(no change[^\n]*\)$/m, "(elements unchanged)") : shown, ...options.extra].join("\n");
      }
    }
    if (options.emit !== false) write(shown, "cua.state");
    if (!options.baseline) seen.add(key);
    return options.emit !== false ? echo(shown) : shown;
  }

  let appsUsed = false, tabsUsed = false;
  async function ocu(tool, args, timeoutMs) {
    appsUsed = true;
    const result = await rpc(`ocu:${tool}`, args, timeoutMs);
    if (result?.isError) throw new Error(textOf(result) || `${tool} failed`);
    return result;
  }

  async function emitScreenshot(result, options = {}) {
    const image = imagesOf(result)[0];
    if (!image) throw new Error(textOf(result) || "No screenshot returned");
    const bytes = Buffer.from(image.data, "base64");
    const shot = { bytes, mimeType: image.mimeType, note: textOf(result), ...imageSize(bytes) };
    const windowId = /(?:^|\n)(?:window |window_id=)(\d+)/.exec(shot.note)?.[1];
    if (windowId && shot.width) shots.set(windowId, { width: shot.width, height: shot.height });
    if (options.emit === false) return shot;
    await output().emitImage({ bytes, mimeType: image.mimeType });
    return echo(shot);
  }

  const ctx = {
    rpc, write, echo, present, dirty, attached, ocu, emitScreenshot, budget, shots,
    emitImage: image => output().emitImage(image),
    obu: (method, params, timeoutMs) => { tabsUsed = true; return rpc(`obu:${method}`, params, timeoutMs); },
    host: (name, params, timeoutMs) => { if (name === "fillAppCredential") appsUsed = true; return rpc(`host:${name}`, params, timeoutMs); },
    showDocs() {
      if (docsShown || !documentation) return;
      docsShown = true;
      write(documentation, "cua.docs");
    },
    forget(prefix) {
      for (const key of [...lastState.keys()]) if (key.startsWith(prefix)) { lastState.delete(key); seen.delete(key); }
    },
    async capture(target, options = {}) {
      return emitScreenshot(await ocu("window_capture", { ...target, ...pick(options, [["maxEdge", "max_edge"], "format", "quality"]) }), options);
    },
    async recordWindow(target, options = {}) {
      const started = JSON.parse(textOf(await ocu("window_record", { action: "start", ...target, ...pick(options, ["fps", ["maxSeconds", "max_seconds"], ["maxMB", "max_mb"], ["maxEdge", "max_edge"], "path"]) })));
      return Object.freeze({ id: started.id, path: started.path, stop: async () => JSON.parse(textOf(await ocu("window_record", { action: "stop", id: started.id }, 60_000))) });
    },
    async resolveItem(item) {
      if (item == null || /^[0-9a-f-]{32,36}$/i.test(String(item))) return item ?? null;
      const items = await rpc("host:credentials", { query: String(item), url: null });
      const exact = items.find(i => i.id === String(item));
      if (exact || items.length === 1) return (exact ?? items[0]).id;
      throw new Error(`${items.length} vault items match "${item}"${items.length ? `: ${items.slice(0, 5).map(i => `${i.id} ${i.name}`).join("; ")}` : ""}. Pass item: <id>`);
    },
  };

  const apps = createApps(ctx);
  const tabs = createTabs(ctx);

  async function bindingFor(target) {
    if (target?.kind === "app" || target?.kind === "tab") return target;
    if (target?.tab !== undefined) return tabs.getTab(target.tab, { initialState: false });
    return null;
  }

  const api = Object.freeze({
    ...apps,
    ...tabs,
    async finalize(options = {}) {
      let done = "ok";
      try {
        if (tabsUsed || !appsUsed) done = await tabs.finalize(options);
      } finally {
        if (appsUsed) {
          const released = textOf(await ocu("release_apps", {}, 20_000));
          for (const binding of [...ctx.dirty]) if (binding.kind === "app") ctx.dirty.delete(binding);
          ctx.forget("app:");
          if (released && released !== "nothing to release") done = `${done}; ${released}`;
        }
      }
      return done;
    },
    async screenshot(target = {}, options = {}) {
      const binding = await bindingFor(target);
      return binding ? binding.screenshot({ ...target, ...options }) : ctx.capture(windowTarget(target), { ...target, ...options });
    },
    async record(target = {}, options = {}) {
      const binding = await bindingFor(target);
      return binding ? binding.record({ ...target, ...options }) : ctx.recordWindow(windowTarget(target), { ...target, ...options });
    },
    async credentials(query, options = {}) {
      const items = await rpc("host:credentials", { query: query ?? null, url: options.url ?? null });
      if (options.emit === false) return items;
      write(items.map(i => `${i.id} ${i.name}${i.uris?.length ? ` — ${i.uris.slice(0, 3).join(", ")}` : ""}${i.has_totp ? " [totp]" : ""}`).join("\n") || "(no matching vault items)", "cua.credentials");
      return echo(items);
    },
    async use(name) {
      checkModuleName(name);
      const file = [userModulesDir(), BUNDLED_MODULES].map(dir => path.join(dir, `${name}.mjs`)).find(existsSync);
      if (!file) throw new Error(`No cua module "${name}"; cua.modules() lists them`);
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
          found.set(name, quoted.replace(/\\(.)/g, "$1"));
        }
      }
      const list = [...found].map(([name, description]) => ({ name, description }));
      if (options.emit === false) return list;
      write(list.map(m => `${m.name}: ${m.description}`).join("\n") || "(no modules)", "cua.modules");
      return echo(list);
    },
    saveModule(name, source) {
      checkModuleName(name);
      const dir = userModulesDir();
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${name}.mjs`);
      writeFileSync(file, String(source));
      return file;
    },
    sleep,
    async waitFor(predicate, { timeout = 10_000, interval = 200 } = {}) {
      if (typeof predicate !== "function") throw new Error("cua.waitFor(fn) takes a function that returns a truthy value when done; for page text use tab.waitFor(\"text\")");
      const wait = waitBudget(timeout, budget());
      const deadline = Date.now() + wait.ms;
      for (;;) {
        const value = await predicate();
        if (value) return value;
        if (Date.now() > deadline) throw new Error(`cua.waitFor timed out after ${wait.ms} ms${wait.note}`);
        await sleep(interval);
      }
    },
  });

  async function flushDirty() {
    for (const binding of [...dirty]) {
      dirty.delete(binding);
      try { await binding.getAXState({ auto: true }); }
      catch (error) { write(`(state after actions on ${binding.kind} ${binding.name ?? binding.id} unavailable: ${error.message})`, "cua.state"); }
    }
  }

  function beginCall() {
    attached.clear();
    dirty.clear();
  }

  async function endCall() {
    const tabIds = [...attached];
    attached.clear();
    await Promise.all(tabIds.map(tabId => ctx.obu("detach", { tabId }, 5000).catch(() => {})));
  }

  return { api, flushDirty, beginCall, endCall };
}
