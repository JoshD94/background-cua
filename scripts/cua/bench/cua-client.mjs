import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";

const [, , stepsFile, outDir = "."] = process.argv;
if (!stepsFile) {
  console.error("usage: node cua-client.mjs steps.json [out-dir]   steps: [{ tool?: 'cua', code?, args? }]");
  process.exit(2);
}
const steps = JSON.parse(readFileSync(stepsFile, "utf8"));
mkdirSync(outDir, { recursive: true });
const server = spawn(process.env.CUA_MCP ?? `${process.env.HOME}/.local/bin/cua-mcp`, [], { stdio: ["pipe", "pipe", "inherit"] });
const waiting = new Map();
readline.createInterface({ input: server.stdout }).on("line", line => {
  const message = JSON.parse(line);
  waiting.get(message.id)?.(message);
  waiting.delete(message.id);
});
let nextId = 1;
const request = (method, params) => new Promise(resolve => {
  const id = nextId++;
  waiting.set(id, resolve);
  server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
});

const report = [];
const t0 = Date.now();
await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "cua-client", version: "1" } });
report.push({ step: "initialize", ms: Date.now() - t0 });
for (const [index, step] of steps.entries()) {
  const tool = step.tool ?? "cua";
  const args = step.args ?? { code: step.code, timeout_ms: step.timeout_ms ?? 60_000 };
  const start = Date.now();
  const reply = await request("tools/call", { name: tool, arguments: args });
  const ms = Date.now() - start;
  const content = reply.result?.content ?? [];
  const text = content.filter(c => c.type === "text").map(c => c.text).join("\n");
  const images = content.filter(c => c.type === "image");
  images.forEach((image, n) => writeFileSync(path.join(outDir, `step${index}-${n}.${image.mimeType === "image/png" ? "png" : "jpg"}`), Buffer.from(image.data, "base64")));
  report.push({ step: step.name ?? `${tool}#${index}`, ms, isError: Boolean(reply.result?.isError), chars: text.length, tokens: Math.round(text.length / 4), images: images.length, text: step.quiet ? text.slice(0, 300) : text });
  console.log(`--- ${step.name ?? index} (${ms} ms${reply.result?.isError ? ", error" : ""})\n${step.quiet ? text.slice(0, 300) : text}`);
}
writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 1));
server.stdin.end();
setTimeout(() => process.exit(0), 3000).unref();
