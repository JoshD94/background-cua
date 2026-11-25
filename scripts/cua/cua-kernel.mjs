import { AsyncLocalStorage } from "node:async_hooks";
import repl from "node:repl";
import { PassThrough } from "node:stream";
import { inspect } from "node:util";
import { parentPort } from "node:worker_threads";
import { createCua } from "./api.mjs";
import { API_DOCS } from "./cua-docs.mjs";

const owner = new AsyncLocalStorage();
const pending = new Map();
let nextId = 1;
let active = null;

const message = error => typeof error?.message === "string" ? error.message : String(error);
const format = value => typeof value === "string" ? value : inspect(value, { depth: 6, breakLength: 100 });

function rpc(method, params, timeoutMs = active?.timeoutMs) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    parentPort.postMessage({ type: "native", id, method, params, timeoutMs });
  });
}

function sniff(bytes) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  throw new Error("emitImage needs PNG, JPEG or WebP bytes");
}

function toImage(value) {
  if (typeof value === "string") {
    const match = /^data:(image\/[^;,]+);base64,(.*)$/s.exec(value);
    if (!match) throw new Error("emitImage accepts an image data URL or bytes");
    return { mimeType: match[1], data: match[2] };
  }
  const raw = value?.bytes ?? value;
  const bytes = Buffer.from(raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw);
  return { mimeType: value?.mimeType ?? sniff(bytes), data: bytes.toString("base64") };
}

function output() {
  const run = owner.getStore();
  if (!run || run !== active) throw new Error("output is only available while cua code runs");
  return run;
}

const fail = (run, error) => { if (run && run === active) run.reject(error); };

function owned(callback) {
  if (typeof callback !== "function") return callback;
  const run = owner.getStore();
  return function (...args) {
    try {
      const value = owner.run(run, () => Reflect.apply(callback, this, args));
      if (typeof value?.then === "function") value.then(undefined, error => fail(run, error));
      return value;
    } catch (error) { fail(run, error); }
  };
}

const { api, flushDirty } = createCua({ rpc, output, documentation: API_DOCS });
const sink = new PassThrough();
sink.resume();
const server = repl.start({
  prompt: "", input: new PassThrough(), output: sink, terminal: false, useGlobal: false, ignoreUndefined: true,
  handleError: error => { fail(owner.getStore(), error); return "ignore"; },
});
server.on("error", () => {});
server._domain?.on("error", error => fail(owner.getStore(), error));
Object.assign(server.context, {
  setTimeout: (callback, ...rest) => setTimeout(owned(callback), ...rest),
  setInterval: (callback, ...rest) => setInterval(owned(callback), ...rest),
  setImmediate: (callback, ...rest) => setImmediate(owned(callback), ...rest),
  queueMicrotask: callback => queueMicrotask(owned(callback)),
});
const nodeRepl = Object.freeze({ write: (value, id) => output().write(value, id), emitImage: async value => output().emitImage(value) });
Object.defineProperty(server.context, "nodeRepl", { value: nodeRepl });
Object.defineProperty(server.context, "cua", { value: api });

async function execute(code, timeoutMs) {
  const content = [];
  const run = {
    timeoutMs,
    write(value, id) { content.push({ type: "text", text: format(value), ...(id ? { _meta: { id } } : {}) }); },
    async emitImage(value) { content.push({ type: "image", ...toImage(await value) }); },
  };
  active = run;
  try {
    const value = await new Promise((resolve, reject) => {
      run.reject = reject;
      owner.run(run, () => server.eval(code, server.context, "cua", (error, result) => error ? reject(error) : resolve(result)));
    });
    await owner.run(run, flushDirty);
    if (!content.length) content.push({ type: "text", text: value === undefined ? "(no output)" : format(value) });
    return { content, isError: false };
  } catch (error) {
    content.push({ type: "text", text: `Error: ${message(error)}` });
    return { content, isError: true };
  } finally {
    active = null;
  }
}

parentPort.on("message", async msg => {
  if (msg.type === "native") {
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    if (msg.error) waiter.reject(new Error(msg.error));
    else waiter.resolve(msg.result);
    return;
  }
  if (msg.type === "exec") {
    if (typeof msg.code !== "string" || !msg.code.trim()) return parentPort.postMessage({ type: "result", id: msg.id, result: { content: [{ type: "text", text: "Error: code is empty" }], isError: true } });
    parentPort.postMessage({ type: "result", id: msg.id, result: await execute(msg.code, msg.timeoutMs) });
  }
});
