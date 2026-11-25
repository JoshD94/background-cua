#!/usr/bin/env node
// Unified computer-use MCP server: one JavaScript REPL tool (`cua`) over Open Computer Use
// (native apps) and Open Browser Use (Brave tabs), plus plain screenshot/record/status tools.
// Runs on the Mac. From another host: ssh mac ~/.local/bin/cua-mcp (stdio passes through).
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { WorkerJavaScriptSession } from "../node-repl/open-computer-use-repl.mjs";
import { OcuBackend, ObuBackend, Router, SecretsEngine, ocuCommand } from "./backends.mjs";
import { createHostOps } from "./host-ops.mjs";
import { CUA_DESCRIPTION, RECORD_DESCRIPTION, SCREENSHOT_DESCRIPTION, SERVER_INSTRUCTIONS } from "./cua-docs.mjs";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 300_000;
const VERSION = "0.1.0";

export function idleSecondsFromIoreg(text) {
  const match = /"HIDIdleTime" = (\d+)/.exec(text);
  return match ? Math.floor(Number(match[1]) / 1e9) : null;
}

function presence() {
  return new Promise(resolve => {
    execFile("/usr/sbin/ioreg", ["-c", "IOHIDSystem", "-d", "4"], { timeout: 3000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      const idle = error ? null : idleSecondsFromIoreg(stdout);
      resolve(idle === null ? "unavailable" : `idle=${idle}s${idle < 600 ? " (user active: no visible launches)" : ""}`);
    });
  });
}

export function toolDefinitions() {
  const target = {
    app: { type: "string", description: "App name or bundle id" },
    title: { type: "string", description: "Window title substring (default: the app's front window)" },
    window_id: { type: "integer", description: "CGWindowID from cua.listWindows()" },
    tab: { type: ["integer", "string"], description: "Brave tab id, or title/URL text" },
  };
  return [
    { name: "cua", description: CUA_DESCRIPTION, annotations: { openWorldHint: false },
      inputSchema: { type: "object", additionalProperties: false, required: ["code"], properties: {
        code: { type: "string", minLength: 1, description: "JavaScript to run with top-level await and the cua API" },
        timeout_ms: { type: "integer", minimum: 1, maximum: MAX_TIMEOUT_MS, description: "Default 30000" },
        title: { type: "string", maxLength: 80, description: "Short description shown to the user" } } } },
    { name: "cua_reset", description: "Discard all REPL bindings and diff baselines; restart the backends' sessions. Apps and tabs are untouched.",
      annotations: { readOnlyHint: true }, inputSchema: { type: "object", additionalProperties: false, properties: {} } },
    { name: "screenshot", description: SCREENSHOT_DESCRIPTION, annotations: { readOnlyHint: true },
      inputSchema: { type: "object", additionalProperties: false, properties: { ...target,
        max_edge: { type: "integer", minimum: 64, maximum: 4096, description: "Longest side in pixels (default 1280)" },
        format: { type: "string", enum: ["jpg", "png"], description: "Default jpg" } } } },
    { name: "record", description: RECORD_DESCRIPTION,
      inputSchema: { type: "object", additionalProperties: false, required: ["action"], properties: { ...target,
        action: { type: "string", enum: ["start", "stop", "list"] },
        id: { type: "string", description: "Recording id (stop)" },
        fps: { type: "integer", minimum: 1, maximum: 30 },
        max_seconds: { type: "integer", minimum: 1, maximum: 1800 },
        max_mb: { type: "integer", minimum: 1, maximum: 2000 },
        max_edge: { type: "integer", minimum: 160, maximum: 3840 } } } },
    { name: "cua_status", description: "Health of the app and browser backends, the user's presence (idle seconds) and active recordings.",
      annotations: { readOnlyHint: true }, inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  ];
}

function snippetForScreenshot(args) {
  const options = { maxEdge: args.max_edge ?? 1280, format: args.format ?? "jpg" };
  const target = {};
  for (const key of ["app", "title", "tab"]) if (args[key] !== undefined) target[key] = args[key];
  if (args.window_id !== undefined) target.windowId = args.window_id;
  return `const s = await cua.screenshot(${JSON.stringify(target)}, ${JSON.stringify(options)}); if (s.note) nodeRepl.write(s.note);`;
}

function snippetForRecord(args) {
  if (args.action === "list") return "nodeRepl.write(await cua.recordings())";
  if (args.action === "stop") {
    if (!args.id) throw new Error("record stop needs id");
    return `nodeRepl.write(await cua.stopRecording(${JSON.stringify(args.id)}))`;
  }
  const target = {};
  for (const key of ["app", "title", "tab"]) if (args[key] !== undefined) target[key] = args[key];
  if (args.window_id !== undefined) target.windowId = args.window_id;
  const options = {};
  for (const [a, k] of [["fps", "fps"], ["max_seconds", "maxSeconds"], ["max_mb", "maxMB"], ["max_edge", "maxEdge"]]) if (args[a] !== undefined) options[k] = args[a];
  return `const r = await cua.record(${JSON.stringify(target)}, ${JSON.stringify(options)}); nodeRepl.write({ id: r.id, path: r.path, stop: "record action=stop id=" + r.id });`;
}

export async function runServer() {
  const ocu = new OcuBackend(ocuCommand());
  const obu = new ObuBackend();
  const host = createHostOps({ obu, ocu, secrets: new SecretsEngine() });
  const router = new Router({ ocu, obu, host });
  const session = new WorkerJavaScriptSession({ native: router, kernelUrl: new URL("./cua-kernel.mjs", import.meta.url) });

  async function runCode(code, timeoutMs = DEFAULT_TIMEOUT_MS, meta = {}) {
    return session.run(code, timeoutMs, meta);
  }

  async function status() {
    const lines = [`cua ${VERSION} (pid ${process.pid})`];
    try {
      await ocu.has("get_app_state");
      lines.push(`apps: Open Computer Use ok (${ocu.tools.size} tools; ${["window_capture", "window_record", "window_list"].map(t => `${t}=${ocu.tools.has(t)}`).join(", ")})`);
    } catch (error) { lines.push(`apps: unavailable — ${error.message}`); }
    try {
      const info = await obu.request("getInfo", {}, 3000);
      lines.push(`tabs: ${info?.name ?? "browser"} ${info?.version ?? ""} via ${obu.status().socket}`);
    } catch (error) { lines.push(`tabs: unavailable — ${error.message}`); }
    lines.push(`presence: ${await presence()}`);
    return { content: [{ type: "text", text: lines.join("\n") }], isError: false };
  }

  let buffer = "";
  let queue = Promise.resolve();
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline < 0) break;
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) queue = queue.then(() => handle(line)).catch(error => console.error(error?.message ?? error));
    }
  });

  async function handle(line) {
    let request;
    try { request = JSON.parse(line); } catch { return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } }); }
    const { id, method, params = {} } = request;
    if (id === undefined) return;
    try {
      if (method === "initialize") {
        return send({ jsonrpc: "2.0", id, result: { protocolVersion: params.protocolVersion ?? "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "cua", version: VERSION }, instructions: SERVER_INSTRUCTIONS } });
      }
      if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
      if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: toolDefinitions() } });
      if (method !== "tools/call") throw new Error(`Unsupported method: ${method}`);
      const args = params.arguments ?? {};
      let result;
      switch (params.name) {
        case "cua": {
          const t = Number.isInteger(args.timeout_ms) && args.timeout_ms > 0 ? Math.min(args.timeout_ms, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
          result = await runCode(args.code, t, request._meta ?? {});
          break;
        }
        case "cua_reset":
          await session.reset();
          result = { content: [{ type: "text", text: "cua session reset" }], isError: false };
          break;
        case "screenshot": result = await runCode(snippetForScreenshot(args)); break;
        case "record": result = await runCode(snippetForRecord(args), 70_000); break;
        case "cua_status": result = await status(); break;
        default: throw new Error(`Unknown tool ${params.name}`);
      }
      return send({ jsonrpc: "2.0", id, result });
    } catch (error) {
      return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `Error: ${error?.message ?? error}` }], isError: true } });
    }
  }

  function send(message) { process.stdout.write(`${JSON.stringify(message)}\n`); }
  let closing;
  const finalizeTabs = () => obu.socket ? obu.request("finalizeTabs", { keep: [] }, 3000).catch(() => {}) : Promise.resolve();
  const shutdown = () => closing ??= session.close().then(() => host.close()).then(finalizeTabs).finally(() => { ocu.close(); obu.close(); });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => void shutdown().finally(() => process.exit(0)));
  process.stdin.on("end", () => void queue.finally(shutdown).finally(() => process.exit(0)));
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  runServer().catch(error => { console.error(`cua-mcp: ${error?.message ?? error}`); process.exit(1); });
}
