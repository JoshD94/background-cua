import { spawn } from "node:child_process";
import readline from "node:readline";
import os from "node:os";

const URL_UNDER_TEST = process.argv[2] ?? "https://en.wikipedia.org/wiki/Computer_mouse";
const RUNS = 5;
const child = spawn(process.env.CUA_MCP ?? `${os.homedir()}/.local/bin/cua-mcp`, [], { stdio: ["pipe", "pipe", "inherit"] });
const waiting = new Map();
readline.createInterface({ input: child.stdout }).on("line", line => { const m = JSON.parse(line); waiting.get(m.id)?.(m); waiting.delete(m.id); });
let nextId = 1;
const rpc = (method, params) => new Promise(resolve => { const id = nextId++; waiting.set(id, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`); });
const run = async code => (await rpc("tools/call", { name: "cua", arguments: { code, timeout_ms: 60_000 } })).result.content.filter(c => c.type === "text").map(c => c.text).join("\n");
await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "bench", version: "1" } });
console.error(await run(`var tab = await cua.createTab(${JSON.stringify(URL_UNDER_TEST)}, { initialState: false, timeoutMs: 30000 }); "opened " + tab.id`));
const variants = {
  "all elements": "await tab.getAXState({ full: true, all: true, emit: false })",
  "default (visible)": "await tab.getAXState({ full: true, emit: false })",
  "viewport": "await tab.getAXState({ full: true, viewport: true, emit: false })",
  "query": `(await tab.query({ text: "click", emit: false })).join("\\n")`,
  "re-read diff": "await tab.getAXState({ emit: false })",
};
const rows = [];
for (const [name, expr] of Object.entries(variants)) {
  const out = JSON.parse(await run(`var times = [], text = ""; for (let i = 0; i < ${RUNS}; i++) { const t = Date.now(); text = ${expr}; times.push(Date.now() - t); } nodeRepl.write(JSON.stringify({ times, chars: text.length }))`));
  const sorted = [...out.times].sort((a, b) => a - b);
  rows.push({ variant: name, p50_ms: sorted[Math.floor(sorted.length / 2)], chars: out.chars, tokens: Math.round(out.chars / 4) });
}
await run(`await cua.finalize(); "closed"`);
console.log(JSON.stringify({ url: URL_UNDER_TEST, rows }, null, 1));
child.stdin.end();
setTimeout(() => process.exit(0), 1500);
