// Backends the unified cua server talks to. Each keeps one persistent connection.
//   ocu: Open Computer Use native MCP (stdio child; it proxies to the LaunchServices app agent
//        that holds the Accessibility and Screen Recording grants).
//   obu: Open Browser Use native host (Unix socket written by the Brave extension's host).
import { spawn } from "node:child_process";
import { createConnection } from "node:net";
import readline from "node:readline";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { endianness } from "node:os";
import path from "node:path";
import { JsonLinePeer } from "../node-repl/open-computer-use-repl.mjs";

const OCU_APP = "/Applications/Open Computer Use.app/Contents/MacOS/OpenComputerUse";

export function ocuCommand(env = process.env) {
  if (env.CUA_OCU_COMMAND) return { command: env.CUA_OCU_COMMAND, args: (env.CUA_OCU_ARGS ?? "mcp").split(/\s+/).filter(Boolean) };
  return { command: OCU_APP, args: ["mcp"] };
}

export class OcuBackend {
  constructor({ command, args } = ocuCommand()) {
    this.command = command;
    this.args = args;
    this.peer = null;
    this.tools = null;
    this.starting = null;
  }

  async #ready() {
    if (this.peer && !this.peer.closed) return this.peer;
    if (!this.starting) {
      this.starting = (async () => {
        // Actions return a short status; state is read explicitly (and diffed) by the adapter.
        // The visual cursor overlay is drawn on Joshua's screen, so it stays off.
        const env = { ...process.env, OPEN_COMPUTER_USE_ACTION_READ_BACK: "0", OPEN_COMPUTER_USE_VISUAL_CURSOR: "0" };
        const peer = new JsonLinePeer({ command: this.command, args: this.args, env });
        await peer.initialize();
        const listed = await peer.request("tools/list", {});
        this.tools = new Set((listed?.tools ?? []).map(tool => tool.name));
        this.peer = peer;
        return peer;
      })().finally(() => { this.starting = null; });
    }
    return this.starting;
  }

  async has(tool) { await this.#ready(); return this.tools.has(tool); }

  async call(name, args = {}, timeoutMs = 30_000) {
    const peer = await this.#ready();
    return peer.request("tools/call", { name, arguments: args }, timeoutMs);
  }

  endSession() { this.peer?.endSession(); }
  close() { this.peer?.close(); this.peer = null; }
}

function socketDir(env = process.env) {
  return env.OPEN_BROWSER_USE_SOCKET_DIR || env.OBU_SOCKET_DIR || "/tmp/open-browser-use";
}

// Same discovery as the browser lane's agent-tabs: OBU_SOCKET, else the newest *.sock (one per
// connected browser profile), else active.json.
export function socketCandidates(env = process.env) {
  if (env.OBU_SOCKET) return [env.OBU_SOCKET];
  const dir = socketDir(env);
  let socks = [];
  try {
    socks = readdirSync(dir).filter(f => f.endsWith(".sock")).map(f => path.join(dir, f))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  } catch {}
  const record = readActiveSocket(env)?.socketPath;
  if (record && !socks.includes(record)) socks.push(record);
  return socks;
}

export function readActiveSocket(env = process.env) {
  const file = path.join(socketDir(env), "active.json");
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}

function encodeFrame(value) {
  const payload = Buffer.from(JSON.stringify(value), "utf8");
  const header = Buffer.alloc(4);
  if (endianness() === "LE") header.writeUInt32LE(payload.length, 0); else header.writeUInt32BE(payload.length, 0);
  return Buffer.concat([header, payload]);
}

export class ObuBackend {
  constructor({ sessionId = `cua-${process.pid}`, env = process.env } = {}) {
    this.env = env;
    this.sessionId = sessionId;
    this.turnId = `turn-${Date.now()}`;
    this.socket = null;
    this.socketPath = null;
    this.buffer = Buffer.alloc(0);
    this.nextId = 1;
    this.pending = new Map();
    this.connecting = null;
    this.listeners = new Set();
  }

  onNotification(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  status() {
    return { socket: this.socketPath ?? socketCandidates(this.env)[0] ?? null, connected: Boolean(this.socket && !this.socket.destroyed) };
  }

  async #connect() {
    if (this.socket && !this.socket.destroyed) return this.socket;
    if (!this.connecting) {
      this.connecting = (async () => {
        for (const candidate of socketCandidates(this.env)) {
          try { return await this.#open(candidate); } catch {}
        }
        throw new Error("Browser bridge is not running: no live Open Browser Use host socket (Brave with the extension; check `agent-tabs status`).");
      })().finally(() => { this.connecting = null; });
    }
    return this.connecting;
  }

  #open(socketPath) {
    return new Promise((resolve, reject) => {
        const socket = createConnection(socketPath);
        const timer = setTimeout(() => { socket.destroy(); reject(new Error("connect timeout")); }, 800);
        socket.once("connect", () => { clearTimeout(timer); this.socket = socket; this.socketPath = socketPath; resolve(socket); });
        socket.once("error", error => { clearTimeout(timer); reject(error); });
        socket.on("data", chunk => this.#onData(chunk));
        socket.on("close", () => {
          if (this.socket === socket) this.socket = null;
          for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error("Browser bridge socket closed")); }
          this.pending.clear();
        });
    });
  }

  #onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const length = endianness() === "LE" ? this.buffer.readUInt32LE(0) : this.buffer.readUInt32BE(0);
      if (this.buffer.length < 4 + length) return;
      const payload = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      let message;
      try { message = JSON.parse(payload.toString("utf8")); } catch { continue; }
      const pending = message?.id !== undefined ? this.pending.get(String(message.id)) : undefined;
      if (!pending) {
        if (message?.method) for (const listener of this.listeners) { try { listener(message); } catch {} }
        continue;
      }
      this.pending.delete(String(message.id));
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message ?? JSON.stringify(message.error)));
      else pending.resolve(message.result);
    }
  }

  async request(method, params = {}, timeoutMs = 15_000) {
    const socket = await this.#connect();
    const id = String(this.nextId++);
    const frame = encodeFrame({ jsonrpc: "2.0", id, method, params: { session_id: this.sessionId, turn_id: this.turnId, ...params } });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Browser bridge ${method} timed out after ${timeoutMs} ms`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      socket.write(frame);
    });
  }

  close() { this.socket?.end(); this.socket = null; }
}

export class SecretsEngine {
  constructor({ command = process.env.CUA_SECRETS_COMMAND || `${process.env.HOME}/.local/bin/agent-secrets`, args = ["engine"] } = {}) {
    this.command = command;
    this.args = args;
    this.child = null;
    this.nextId = 1;
    this.waiting = new Map();
  }

  #start() {
    if (this.child && this.child.exitCode === null && !this.child.killed) return this.child;
    const child = spawn(this.command, this.args, { stdio: ["pipe", "pipe", "ignore"] });
    readline.createInterface({ input: child.stdout }).on("line", line => {
      let reply;
      try { reply = JSON.parse(line); } catch { return; }
      const waiter = this.waiting.get(reply.id);
      if (!waiter) return;
      this.waiting.delete(reply.id);
      clearTimeout(waiter.timer);
      waiter.resolve(reply);
    });
    const fail = error => {
      for (const waiter of this.waiting.values()) { clearTimeout(waiter.timer); waiter.resolve({ ok: false, refused: `agent-secrets unavailable: ${error}` }); }
      this.waiting.clear();
      if (this.child === child) this.child = null;
    };
    child.on("error", error => fail(error.code ?? error.message));
    child.on("exit", code => fail(`exited ${code}`));
    this.child = child;
    return child;
  }

  ask(request, timeoutMs = 60_000) {
    const child = this.#start();
    const id = this.nextId++;
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.waiting.delete(id); resolve({ ok: false, refused: "agent-secrets timed out" }); }, timeoutMs);
      this.waiting.set(id, { resolve, timer });
      child.stdin.write(`${JSON.stringify({ id, ...request })}\n`);
    });
  }

  close() { this.child?.stdin.end(); this.child = null; }
}

// One object the JS worker brokers all requests through: "ocu:<tool>", "obu:<method>", "host:<op>".
export class Router {
  constructor({ ocu, obu, host = {} }) {
    this.ocu = ocu;
    this.obu = obu;
    this.host = host;
  }

  async request(method, params = {}, timeoutMs) {
    const colon = method.indexOf(":");
    const backend = method.slice(0, colon), name = method.slice(colon + 1);
    if (backend === "ocu") {
      if (name === "?has") return this.ocu.has(params.tool);
      return this.ocu.call(name, params, timeoutMs ?? 30_000);
    }
    if (backend === "obu") return this.obu.request(name, params, timeoutMs ?? 15_000);
    if (backend === "host" && typeof this.host[name] === "function") return this.host[name](params);
    throw new Error(`Unknown backend request ${method}`);
  }

  endSession() { this.ocu.endSession(); }
}
