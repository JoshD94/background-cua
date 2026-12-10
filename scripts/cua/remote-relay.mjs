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

async function reconnect() {
  const { proc, exited, request } = spawnChild();
  child = proc;
  const answer = await Promise.race([request(initialize), exited.then(() => ({ error: { message: "closed" } }))]);
  if (answer.error || child !== proc) {
    if (child === proc) child = null;
    proc.kill();
    throw new Error(`cua could not reach the Mac (${stderrTail.trim().split("\n").pop() || answer.error.message}). `
      + "The next call tries again.");
  }
  if (initialized) proc.stdin.write(`${JSON.stringify(initialized)}\n`);
  ready = true;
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
        starting ??= reconnect().finally(() => { starting = null; });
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
    const { proc } = spawnChild();
    child = proc;
    ready = true;
    forward(message);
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
