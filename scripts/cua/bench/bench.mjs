#!/usr/bin/env node
// Benchmark the cua MCP server (and raw Open Computer Use for comparison) against the invisible
// fixture. Usage:
//   node bench.mjs --label mac --cmd "$HOME/.local/bin/cua-mcp" [--raw "/Applications/Open Computer Use.app/Contents/MacOS/OpenComputerUse mcp"]
//   node bench.mjs --label remote --cmd "ssh mac .local/bin/cua-mcp"
// Tokens are estimated: text chars / 4; images (w*h)/750 per Anthropic's image token formula.
import { spawn } from "node:child_process";
import readline from "node:readline";
import { writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const opt = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : fallback; };
const LABEL = opt("label", "run");
const CMD = opt("cmd");
const RAW = opt("raw");
const APP = opt("app", "CUA Bench Fixture");
const TAB = opt("tab");
const N = Number(opt("n", "10"));
const OUT = opt("out");

function client(commandLine) {
  const t0 = performance.now();
  const child = spawn("/bin/sh", ["-c", `exec ${commandLine}`], { stdio: ["pipe", "pipe", "inherit"] });
  const pending = new Map(); let next = 1;
  readline.createInterface({ input: child.stdout }).on("line", line => {
    let m; try { m = JSON.parse(line); } catch { return; }
    pending.get(m.id)?.(m); pending.delete(m.id);
  });
  const rpc = (method, params = {}) => new Promise(resolve => {
    const id = next++; pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  return { child, t0, rpc, close: () => { child.stdin.end(); setTimeout(() => child.kill(), 500).unref(); } };
}

function measure(result) {
  let chars = 0, imageTokens = 0, bytes = 0;
  for (const c of result?.content ?? []) {
    if (c.type === "text") chars += c.text.length;
    if (c.type === "image") {
      const buf = Buffer.from(c.data, "base64"); bytes += buf.length;
      const { w, h } = imageSize(buf); imageTokens += Math.round((w * h) / 750);
    }
  }
  return { chars, tokens: Math.round(chars / 4) + imageTokens, imageTokens, imageBytes: bytes };
}

function imageSize(buf) {
  if (buf[0] === 0x89) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  for (let i = 2; i < buf.length;) { // JPEG SOF scan
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1], len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return { w: 0, h: 0 };
}

const stats = xs => {
  const s = [...xs].sort((a, b) => a - b);
  const q = p => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, p50: Math.round(q(0.5)), p95: Math.round(q(0.95)), min: Math.round(s[0]), max: Math.round(s[s.length - 1]) };
};

async function timed(c, name, args) {
  const t = performance.now();
  const r = await c.rpc("tools/call", { name, arguments: args });
  const ms = performance.now() - t;
  if (r.error || r.result?.isError) throw new Error(`${name} failed: ${JSON.stringify(r.error ?? r.result.content?.[0]?.text).slice(0, 300)}`);
  return { ms, ...measure(r.result), text: (r.result.content ?? []).filter(x => x.type === "text").map(x => x.text).join("\n") };
}

async function repeat(n, fn) {
  const runs = [];
  for (let i = 0; i < n; i++) runs.push(await fn(i));
  return { ms: stats(runs.map(r => r.ms)), tokens: stats(runs.map(r => r.tokens)), sample: runs[runs.length - 1].text.slice(0, 400) };
}

const results = { label: LABEL, cmd: CMD, app: APP, at: new Date().toISOString(), cua: {}, raw: {} };

async function benchCua() {
  const c = client(CMD);
  const init = await c.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "bench", version: "1" } });
  await c.rpc("tools/list");
  results.cua.startup_ms = Math.round(performance.now() - c.t0);
  void init;
  const js = code => timed(c, "cua", { code });

  const first = await js(`var app = await cua.getApp(${JSON.stringify(APP)})`);
  results.cua.first_getApp = { ms: Math.round(first.ms), tokens: first.tokens, note: "includes one-time API docs" };
  const findIndex = (text, label) => Number(new RegExp(`^\\s*(\\d+) .*${label}`, "m").exec(text)?.[1]);
  const full = await js(`await app.getAXState({ full: true })`);
  const items = Array.from({ length: 6 }, (_, k) => findIndex(full.text, `Item ${k + 3}\\b`));
  const nameField = findIndex(full.text, "text field.*Name") || findIndex(full.text, "Name");
  const agree = findIndex(full.text, "I agree");
  results.cua.indexes = { items, nameField, agree };

  results.cua.state_full = await repeat(N, () => js(`await app.getAXState({ full: true })`));
  results.cua.state_diff_nochange = await repeat(N, () => js(`await app.getAXState()`));
  results.cua.query = await repeat(N, () => js(`await app.query({ text: "Item 7" })`));
  results.cua.click_with_auto_state = await repeat(N, i => js(`await app.click(${items[i % items.length]})`));
  results.cua.noop_roundtrip = await repeat(N, () => js(`1`));

  // Same task two ways: one batched call vs one call per action (each returning state).
  const steps = [
    `await app.click(${items[0]})`, `await app.click(${items[1]})`, `await app.click(${items[2]})`,
    `await app.setValue(${nameField}, "bench ${Date.now() % 1000}")`, `await app.click(${agree})`, `await app.click(${items[3]})`,
  ];
  const tb = performance.now();
  const batched = await js(steps.join(";\n"));
  results.cua.task_batched = { ms: Math.round(performance.now() - tb), round_trips: 1, tokens: batched.tokens, steps: steps.length };
  const tu = performance.now(); let tokens = 0;
  for (const s of steps) tokens += (await js(s)).tokens;
  results.cua.task_unbatched = { ms: Math.round(performance.now() - tu), round_trips: steps.length, tokens, steps: steps.length };

  for (const [name, args] of [["jpg_1280", { maxEdge: 1280, format: "jpg" }], ["png_1280", { maxEdge: 1280, format: "png" }], ["jpg_800", { maxEdge: 800, format: "jpg" }]]) {
    results.cua[`screenshot_${name}`] = await repeat(Math.min(N, 5), () => js(`await app.screenshot(${JSON.stringify(args)})`).then(r => ({ ...r, text: `${r.imageBytes} bytes, ${r.imageTokens} image tokens` })));
  }

  const rec = await js(`var rec = await app.record({ fps: 8, maxSeconds: 30 }); nodeRepl.write(rec.id)`);
  await js(`for (const i of ${JSON.stringify(items)}) { await app.click(i); await cua.sleep(400) }`);
  const stopped = await js(`nodeRepl.write(JSON.stringify(await rec.stop()))`);
  results.cua.record = { start_ms: Math.round(rec.ms), stop_ms: Math.round(stopped.ms), summary: JSON.parse(stopped.text) };

  if (TAB) {
    const t1 = await js(`var tab = await cua.getTab(${JSON.stringify(TAB)})`);
    results.cua.tab_first = { ms: Math.round(t1.ms), tokens: t1.tokens };
    results.cua.tab_state_full = await repeat(N, () => js(`await tab.getAXState({ full: true })`));
    results.cua.tab_state_diff = await repeat(N, () => js(`await tab.getAXState()`));
    results.cua.tab_screenshot = await repeat(3, () => js(`await tab.screenshot({ maxEdge: 1280 })`));
  }
  c.close();
}

async function benchRaw() {
  // Open Computer Use's own MCP, hands-style: one tool call per action, state (with screenshot) after each.
  const c = client(RAW);
  await c.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "bench", version: "1" } });
  results.raw.startup_ms = Math.round(performance.now() - c.t0);
  const call = (name, args) => timed(c, name, args);
  results.raw.get_app_state_with_screenshot = await repeat(N, () => call("get_app_state", { app: APP }));
  results.raw.get_app_state_ax_only = await repeat(N, () => call("get_app_state", { app: APP, include_screenshot: false }));
  const state = await call("get_app_state", { app: APP, include_screenshot: false });
  const idx = Number(/^\s*(\d+) .*Item 5\b/m.exec(state.text)?.[1]);
  results.raw.click_then_state = await repeat(N, async () => {
    const a = await call("click", { app: APP, element_index: String(idx) });
    const b = await call("get_app_state", { app: APP });
    return { ms: a.ms + b.ms, tokens: a.tokens + b.tokens, text: b.text };
  });
  c.close();
}

try {
  if (CMD) await benchCua();
  if (RAW) await benchRaw();
} catch (error) {
  results.error = String(error?.stack ?? error);
}
const json = JSON.stringify(results, null, 1);
if (OUT) writeFileSync(OUT, json);
console.log(json);
process.exit(results.error ? 1 : 0);
