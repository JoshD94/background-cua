// Read-only latency/token benchmark (no actions, no screenshots, nothing launched).
// node readonly.mjs "<mcp command>" [app] [n]
import { spawn } from "node:child_process";
import readline from "node:readline";
const [cmd, app = "Finder", nArg = "10"] = process.argv.slice(2); const n = Number(nArg);
const T0 = performance.now();
const c = spawn("/bin/sh", ["-c", `exec ${cmd}`], { stdio: ["pipe", "pipe", "inherit"] });
let id = 0; const p = {};
readline.createInterface({ input: c.stdout }).on("line", l => { const m = JSON.parse(l); p[m.id]?.(m); });
const rpc = (method, params = {}) => new Promise(r => { p[++id] = r; c.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
const js = async code => { const t = performance.now(); const r = await rpc("tools/call", { name: "cua", arguments: { code } }); const text = r.result.content.map(x => x.text ?? "").join("\n"); if (r.result.isError) throw new Error(text); return { ms: performance.now() - t, tokens: Math.round(text.length / 4), text }; };
const stat = xs => { const s = xs.map(x => x.ms).sort((a, b) => a - b); return { p50_ms: Math.round(s[s.length >> 1]), p95_ms: Math.round(s[Math.floor(s.length * 0.95)] ?? s.at(-1)), tokens: xs.at(-1).tokens }; };
const rep = async (code) => { const xs = []; for (let i = 0; i < n; i++) xs.push(await js(code)); return stat(xs); };
await rpc("initialize", {});
const out = { startup_ms: Math.round(performance.now() - T0) };
const first = await js(`var app = await cua.getApp(${JSON.stringify(app)})`);
out.first_getApp = { ms: Math.round(first.ms), tokens: first.tokens };
out.state_full = await rep("await app.getAXState({ full: true })");
out.state_diff = await rep("await app.getAXState()");
out.query = await rep('await app.query({ text: "Downloads" })');
out.noop = await rep("1");
console.log(JSON.stringify(out));
c.stdin.end(); setTimeout(() => process.exit(0), 300);
