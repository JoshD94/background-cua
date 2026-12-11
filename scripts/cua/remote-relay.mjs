import { spawn } from "node:child_process";
import readline from "node:readline";

const [command, ...args] = process.argv.slice(2);
if (!command) {
  process.stderr.write("usage: remote-relay.mjs <command> [args...]\n");
  process.exit(2);
}

const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
const DROPPED = "The link to the Mac dropped during this call. cua reconnects on the next call with a fresh session, so earlier "
  + "bindings (tabs, apps, variables) are gone. Check whether this call's action happened before repeating it.";
const parseEnvInt = (value, fallback, min) => {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
};
const CONNECT_TIMEOUT_MS = parseEnvInt(process.env.CUA_RELAY_CONNECT_TIMEOUT_MS, 15_000, 100);
const RETRY_LIMIT = parseEnvInt(process.env.CUA_RELAY_RETRIES, 1, 0);
const RETRY_DELAY_MS = parseEnvInt(process.env.CUA_RELAY_RETRY_DELAY_MS, 400, 0);

let child = null;
let ready = false;
let starting = null;
let initialize = null;
let initialized = null;
let stderrTail = "";
let replay = 0;
const pending = new Map();
const queue = [];

function fail(id, method, text) {
  if (id === undefined) return;
  if (method === "tools/call") send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: true } });
  else send({ jsonrpc: "2.0", id, error: { code: -32000, message: text } });
}

function spawnChild() {
  const proc = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
  const replays = new Map();
  stderrTail = "";
  proc.stderr.on("data", chunk => {
    process.stderr.write(chunk);
    stderrTail = (stderrTail + chunk).slice(-400);
  });
  readline.createInterface({ input: proc.stdout }).on("line", line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.id !== undefined && replays.has(message.id) && message.method === undefined) {
      replays.get(message.id)(message);
      replays.delete(message.id);
      return;
    }
    if (message.id !== undefined && message.method === undefined) pending.delete(message.id);
    process.stdout.write(`${line}\n`);
  });
  proc.on("error", () => {});
  proc.stdin.on("error", () => {});
  const exited = new Promise(resolve => proc.on("close", resolve));
  exited.then(() => {
    if (child === proc) {
      child = null;
      ready = false;
      for (const [id, method] of pending) fail(id, method, DROPPED);
      pending.clear();
    }
    for (const resolve of replays.values()) resolve({ error: { message: "closed" } });
    replays.clear();
  });
  const request = message => new Promise(resolve => {
    const id = `relay-${++replay}`;
    replays.set(id, resolve);
    proc.stdin.write(`${JSON.stringify({ ...message, id })}\n`);
  });
  return { proc, exited, request };
}

async function connectOnce(replayInitialized) {
  const { proc, exited, request } = spawnChild();
  child = proc;
  let timer;
  const timedOut = new Promise(resolve => {
    timer = setTimeout(() => resolve({ error: { message: `connect timed out after ${CONNECT_TIMEOUT_MS} ms` } }), CONNECT_TIMEOUT_MS);
  });
  const answer = await Promise.race([request(initialize), exited.then(() => ({ error: { message: "closed" } })), timedOut]);
  clearTimeout(timer);
  if (answer.error || child !== proc) {
    if (child === proc) child = null;
    proc.kill();
    setTimeout(() => proc.kill("SIGKILL"), 500).unref();
    throw new Error(`cua could not reach the Mac (${stderrTail.trim().split("\n").pop() || answer.error.message}). `
      + "The next call tries again.");
  }
  if (replayInitialized && initialized) proc.stdin.write(`${JSON.stringify(initialized)}\n`);
  ready = true;
  return answer;
}

async function reconnect(replayInitialized = true) {
  let lastError;
  for (let attempt = 0; attempt <= RETRY_LIMIT; attempt++) {
    try { return await connectOnce(replayInitialized); }
    catch (error) {
      lastError = error;
      if (attempt < RETRY_LIMIT && RETRY_DELAY_MS > 0) await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS));
    }
  }
  throw lastError;
}

function forward(message) {
  if (message.id !== undefined && message.method !== undefined) pending.set(message.id, message.method);
  child.stdin.write(`${JSON.stringify(message)}\n`);
}

async function drain() {
  while (queue.length) {
    const message = queue[0];
    if (!ready) {
      if (!initialize) {
        queue.shift();
        fail(message.id, message.method, "cua is not initialized");
        continue;
      }
      try {
        starting ??= reconnect(true).finally(() => { starting = null; });
        await starting;
      } catch (error) {
        queue.shift();
        fail(message.id, message.method, error.message);
        continue;
      }
    }
    forward(queue.shift());
  }
}

let draining = Promise.resolve();
readline.createInterface({ input: process.stdin }).on("line", line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method === "initialize" && !initialize) {
    initialize = message;
    const init = reconnect(false);
    starting = init.finally(() => { starting = null; });
    draining = draining.then(() => init.then(
      answer => send({ ...answer, id: message.id }),
      error => fail(message.id, message.method, error.message),
    )).then(drain);
    return;
  }
  if (message.method === "notifications/initialized") initialized = message;
  if (ready && !queue.length) return forward(message);
  queue.push(message);
  draining = draining.then(drain);
}).on("close", () => {
  draining.finally(() => {
    if (child) {
      child.stdin.end();
      setTimeout(() => process.exit(0), 4000).unref();
      child.on("close", () => process.exit(0));
    } else process.exit(0);
  });
});
