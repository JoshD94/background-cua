// Benchmark on existing windows (read-only AX, capture, recording). Prints stats only, never content.
// node existing.mjs "<mcp command>" <axApp> <axWindowId> <captureWindowId> [n]
import { spawn } from "node:child_process";
import readline from "node:readline";
const [cmd, axApp, axWin, capWin, nArg = "10"] = process.argv.slice(2); const n = Number(nArg);
const T0 = performance.now();
const c = spawn("/bin/sh", ["-c", `exec ${cmd}`], { stdio: ["pipe", "pipe", "inherit"] });
let id = 0; const p = {};
readline.createInterface({ input: c.stdout }).on("line", l => { const m = JSON.parse(l); p[m.id]?.(m); });
const rpc = (method, params = {}) => new Promise(r => { p[++id] = r; c.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
function size(b) { if (b[0] === 0x89) return [b.readUInt32BE(16), b.readUInt32BE(20)]; for (let i = 2; i < b.length;) { if (b[i] !== 0xff) { i++; continue; } const m = b[i + 1], l = b.readUInt16BE(i + 2); if (m >= 0xc0 && m <= 0xc3) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]; i += 2 + l; } return [0, 0]; }
const js = async code => {
  const t = performance.now(); const r = await rpc("tools/call", { name: "cua", arguments: { code, timeout_ms: 60000 } }); const ms = performance.now() - t;
  let chars = 0, img = 0, bytes = 0; let text = "";
  for (const x of r.result.content) { if (x.type === "text") { chars += x.text.length; text += x.text; } else { const b = Buffer.from(x.data, "base64"); bytes += b.length; const [w, h] = size(b); img += Math.round(w * h / 750); } }
  if (r.result.isError) throw new Error(text.slice(-400));
  return { ms, tokens: Math.round(chars / 4) + img, bytes, text };
};
const stat = xs => { const s = xs.map(x => x.ms).sort((a, b) => a - b); return { p50_ms: Math.round(s[s.length >> 1]), p95_ms: Math.round(s[Math.floor(s.length * 0.95)] ?? s.at(-1)), tokens: xs.at(-1).tokens, ...(xs.at(-1).bytes ? { bytes: xs.at(-1).bytes } : {}) }; };
const safe = async (key, f) => { try { out[key] = await f(); } catch (e) { out[key] = { error: String(e.message).split("\n").pop().slice(0, 200) }; } };
const rep = async (code, k = n) => { const xs = []; for (let i = 0; i < k; i++) xs.push(await js(code)); return stat(xs); };
await rpc("initialize", {});
const out = { startup_ms: Math.round(performance.now() - T0) };
await safe("noop", () => rep("1"));
let first = { ms: 0, tokens: 0 }; try { first = await js(`var app = await cua.getApp(${JSON.stringify(axApp)}, { windowId: ${axWin} })`); } catch (e) { out.first_error = e.message.split("\n").pop(); }
out.first_getApp = { ms: Math.round(first.ms), tokens: first.tokens };
await safe("state_full", () => rep("await app.getAXState({ full: true })"));
await safe("state_diff", () => rep("await app.getAXState()"));
await safe("query", () => rep('await app.query({ text: "Claude" })'));
await safe("raw_state_with_screenshot", () => rep("await app.getAXState({ full: true, screenshot: true })", 5));
await safe("batch_5_queries_1_call", () => rep('for (const t of ["New", "Search", "Settings", "Claude", "Share"]) await app.query({ text: t, emit: false }); "ok"', 5));
for (const [k, o] of [["jpg_1280", { maxEdge: 1280, format: "jpg" }], ["png_1280", { maxEdge: 1280, format: "png" }], ["jpg_800", { maxEdge: 800, format: "jpg" }]]) {
  await safe(`screenshot_${k}`, () => rep(`await cua.screenshot({ windowId: ${capWin} }, ${JSON.stringify(o)})`, 5));
}
try {
const t = performance.now();
await js(`var rec = await cua.record({ windowId: ${capWin} }, { fps: 8, maxSeconds: 30 }); "started"`);
const start_ms = performance.now() - t;
await js("await cua.sleep(5000)");
const stopped = await js("JSON.stringify(await rec.stop())");
const summary = JSON.parse(stopped.text); delete summary.window;
out.record_5s = { start_ms: Math.round(start_ms), stop_ms: Math.round(stopped.ms), ...summary };
} catch (e) { out.record_5s = { error: e.message.split("\n").pop().slice(0, 200) }; }
console.log(JSON.stringify(out, null, 1));
c.stdin.end(); setTimeout(() => process.exit(0), 300);
