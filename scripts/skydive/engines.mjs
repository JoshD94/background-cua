import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { SYSTEM_PROMPT, extractJsonDecision, parseNdjsonActionLine } from "./schema.mjs";

const CLAUDE_MODELS = {
  "claude-haiku": { model: "haiku", effort: "low", label: "Claude Haiku 5.5 (Personal)" },
  "claude-sonnet": { model: "sonnet", effort: "low", label: "Claude Sonnet 5.5 (Personal)" },
  "claude-opus": { model: "opus", effort: "low", label: "Claude Opus 5.5 (Personal)" },
};

const AGY_MODELS = {
  "agy-hydrogen": { model: "gemini-4-hydrogen-low", label: "Antigravity Gemini 4 Hydrogen (Personal)" },
  "agy-carbon": { model: "gemini-4-carbon-low", label: "Antigravity Gemini 4 Carbon (Personal)" },
  "agy-neon": { model: "gemini-4-neon-low", label: "Antigravity Gemini 4 Neon (Personal)" },
};

export function resolveClaudeCommand() {
  const home = os.homedir();
  const personalWrapper = path.join(home, ".local/bin/personal");
  if (process.platform === "linux" && existsSync(personalWrapper)) {
    return { command: personalWrapper, prefixArgs: ["claude"] };
  }
  const localClaude = path.join(home, ".local/bin/claude");
  if (existsSync(localClaude)) return { command: localClaude, prefixArgs: [] };
  return { command: "claude", prefixArgs: [] };
}

export function resolveAntigravityBin() {
  const home = os.homedir();
  const archDir = process.platform === "darwin" ? "darwin-arm64" : "linux-x64";
  const versionsDir = path.join(home, ".t3/tools/antigravity-acp", archDir, "versions");
  if (existsSync(versionsDir)) {
    const entries = readdirSync(versionsDir)
      .map(v => ({ full: path.join(versionsDir, v, "antigravity"), m: statSync(path.join(versionsDir, v)).mtimeMs }))
      .filter(e => existsSync(e.full))
      .sort((a, b) => b.m - a.m);
    if (entries.length) return entries[0].full;
  }
  return "antigravity";
}

export class ClaudeStreamEngine {
  constructor({ engineName = "claude-haiku", model, effort, systemPrompt = SYSTEM_PROMPT, timeoutMs = 25_000, cwd = os.tmpdir() } = {}) {
    const preset = CLAUDE_MODELS[engineName] ?? CLAUDE_MODELS["claude-haiku"];
    this.name = engineName;
    this.label = preset.label;
    this.model = model ?? preset.model;
    this.effort = effort ?? preset.effort;
    this.systemPrompt = systemPrompt;
    this.timeoutMs = timeoutMs;
    this.cwd = cwd;
    this.proc = null;
    this.pending = null;
    this.stderr = "";
    this.calls = 0;
    this.warmed = false;
  }

  #ensureStarted() {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) return;
    const { command, prefixArgs } = resolveClaudeCommand();
    const args = [
      ...prefixArgs,
      "-p",
      "--model", this.model,
      "--effort", this.effort,
      "--tools", "",
      "--strict-mcp-config",
      "--mcp-config", '{"mcpServers":{}}',
      "--disable-slash-commands",
      "--no-session-persistence",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--include-partial-messages",
      "--verbose",
      "--system-prompt", this.systemPrompt,
    ];
    this.stderr = "";
    this.proc = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], cwd: this.cwd });
    this.proc.stderr.on("data", chunk => { this.stderr = (this.stderr + chunk.toString()).slice(-2000); });
    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on("line", line => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.type === "stream_event" && this.pending && msg.event?.type === "content_block_delta" && msg.event.delta?.type === "text_delta") {
        const delta = String(msg.event.delta.text ?? "");
        if (delta) {
          this.pending.lineBuf += delta;
          let nl = this.pending.lineBuf.indexOf("\n");
          while (nl !== -1) {
            const candidate = this.pending.lineBuf.slice(0, nl);
            this.pending.lineBuf = this.pending.lineBuf.slice(nl + 1);
            const act = parseNdjsonActionLine(candidate);
            if (act) {
              if (this.pending.firstActionMs === null) {
                this.pending.firstActionMs = Math.round(performance.now() - this.pending.startedAt);
              }
              try { this.pending.onAction?.(act, this.pending.firstActionMs); } catch {}
            }
            nl = this.pending.lineBuf.indexOf("\n");
          }
        }
      }
      if (msg.type === "result" && this.pending) {
        const { resolve, timer, lineBuf, onAction, startedAt } = this.pending;
        let firstActionMs = this.pending.firstActionMs;
        if (lineBuf.trim()) {
          const act = parseNdjsonActionLine(lineBuf);
          if (act) {
            if (firstActionMs === null) firstActionMs = Math.round(performance.now() - startedAt);
            try { onAction?.(act, firstActionMs); } catch {}
          }
        }
        this.pending = null;
        clearTimeout(timer);
        resolve({ msg, firstActionMs });
      }
    });
    this.proc.on("exit", code => {
      if (this.pending) {
        const { reject, timer } = this.pending;
        this.pending = null;
        clearTimeout(timer);
        reject(new Error(`Claude engine exited (${code}): ${this.stderr.trim()}`));
      }
      this.proc = null;
      this.warmed = false;
    });
  }

  async prewarm() {
    if (this.warmed && this.proc && !this.proc.killed && this.proc.exitCode === null) return 0;
    this.#ensureStarted();
    const t0 = performance.now();
    await this.decide('Goal: warmup\nState:\n0 button "OK"').catch(() => null);
    this.warmed = Boolean(this.proc && !this.proc.killed && this.proc.exitCode === null);
    return Math.round(performance.now() - t0);
  }

  async decide(prompt, { image = null, onAction = null } = {}) {
    this.#ensureStarted();
    this.calls++;
    const t0 = performance.now();
    const content = image?.base64
      ? [
          { type: "image", source: { type: "base64", media_type: image.mimeType || "image/jpeg", data: image.base64 } },
          { type: "text", text: prompt },
        ]
      : prompt;
    const { msg, firstActionMs } = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null;
        reject(new Error(`${this.name} timed out after ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      this.pending = { resolve, reject, timer, lineBuf: "", onAction, startedAt: t0, firstActionMs: null };
      this.proc.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`);
    });
    const ms = Math.round(performance.now() - t0);
    const raw = String(msg?.result ?? "");
    const decision = extractJsonDecision(raw);
    return {
      engine: this.name,
      ms,
      firstActionMs: firstActionMs ?? ms,
      raw,
      decision,
      costUsd: 0,
      usage: msg?.usage ?? null,
    };
  }

  close() {
    if (!this.proc) return;
    try { this.proc.stdin.end(); } catch {}
    try { this.proc.kill("SIGTERM"); } catch {}
    this.proc = null;
    this.warmed = false;
  }
}

export class AntigravityStreamEngine {
  constructor({ engineName = "agy-hydrogen", model, systemPrompt = SYSTEM_PROMPT, timeoutMs = 25_000, cwd = os.tmpdir() } = {}) {
    const preset = AGY_MODELS[engineName] ?? AGY_MODELS["agy-hydrogen"];
    this.name = engineName;
    this.label = preset.label;
    this.model = model ?? preset.model;
    this.systemPrompt = systemPrompt;
    this.timeoutMs = timeoutMs;
    this.cwd = cwd;
    this.proc = null;
    this.pending = null;
    this.stderr = "";
    this.calls = 0;
    this.warmed = false;
  }

  #ensureStarted() {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) return;
    const bin = resolveAntigravityBin();
    this.stderr = "";
    this.proc = spawn(bin, [
      "--model", this.model,
      "--disable-slash-commands",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "-p", "",
    ], { stdio: ["pipe", "pipe", "pipe"], cwd: this.cwd });
    this.proc.stderr.on("data", chunk => { this.stderr = (this.stderr + chunk.toString()).slice(-2000); });
    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on("line", line => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.event === "result" && this.pending) {
        const { resolve, timer } = this.pending;
        this.pending = null;
        clearTimeout(timer);
        resolve(msg.result);
      }
    });
    this.proc.on("exit", code => {
      if (this.pending) {
        const { reject, timer } = this.pending;
        this.pending = null;
        clearTimeout(timer);
        reject(new Error(`Antigravity engine exited (${code}): ${this.stderr.trim()}`));
      }
      this.proc = null;
      this.warmed = false;
    });
  }

  async prewarm() {
    if (this.warmed && this.proc && !this.proc.killed && this.proc.exitCode === null) return 0;
    this.#ensureStarted();
    const t0 = performance.now();
    await this.decide('Goal: warmup\nState:\n0 button "OK"').catch(() => null);
    this.warmed = Boolean(this.proc && !this.proc.killed && this.proc.exitCode === null);
    return Math.round(performance.now() - t0);
  }

  async decide(prompt) {
    this.#ensureStarted();
    const content = this.calls === 0 ? `${this.systemPrompt}\n\n${prompt}` : prompt;
    this.calls++;
    const t0 = performance.now();
    const res = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null;
        reject(new Error(`${this.name} timed out after ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      this.pending = { resolve, reject, timer };
      this.proc.stdin.write(`${JSON.stringify({ event: "user", message: { role: "user", content } })}\n`);
    });
    const ms = Math.round(performance.now() - t0);
    const raw = String(res?.response ?? "");
    const decision = extractJsonDecision(raw);
    return {
      engine: this.name,
      ms,
      raw,
      decision,
      costUsd: 0,
      usage: res?.usage ?? null,
    };
  }

  close() {
    if (!this.proc) return;
    try { this.proc.stdin.end(); } catch {}
    try { this.proc.kill("SIGTERM"); } catch {}
    this.proc = null;
    this.warmed = false;
  }
}

export function createSingleEngine(engineName = "claude-haiku", options = {}) {
  if (engineName in CLAUDE_MODELS) return new ClaudeStreamEngine({ engineName, ...options });
  if (engineName in AGY_MODELS) return new AntigravityStreamEngine({ engineName, ...options });
  throw new Error(`Unknown Skydive engine "${engineName}". Valid: ${[...Object.keys(CLAUDE_MODELS), ...Object.keys(AGY_MODELS)].join(", ")}`);
}

export function createTieredEngine({
  primary = "claude-haiku",
  escalate = "claude-sonnet",
  confidenceFloor = 0.72,
  options = {},
} = {}) {
  const fast = typeof primary === "string" ? createSingleEngine(primary, options) : primary;
  let strong = typeof escalate === "string" && escalate && escalate !== primary ? null : (typeof escalate === "object" ? escalate : null);
  const escalateName = typeof escalate === "string" && escalate !== primary ? escalate : null;

  function getStrong() {
    if (!strong && escalateName) strong = createSingleEngine(escalateName, options);
    return strong;
  }

  return {
    name: escalateName ? `${fast.name}->${escalateName}` : fast.name,
    async prewarm() {
      return fast.prewarm ? fast.prewarm() : 0;
    },
    async decide(prompt, { image = null, forceEscalate = false, onAction = null } = {}) {
      if (forceEscalate && getStrong()) {
        const res = await getStrong().decide(prompt, { image, onAction });
        return { ...res, escalated: true };
      }
      const first = await fast.decide(prompt, { image, onAction });
      const lowConf = !first.decision || first.decision.c < confidenceFloor;
      if (lowConf && getStrong()) {
        const second = await getStrong().decide(prompt, { image, onAction });
        return {
          ...second,
          ms: first.ms + second.ms,
          escalated: true,
          firstMs: first.ms,
        };
      }
      return { ...first, escalated: false };
    },
    close() {
      fast.close?.();
      strong?.close?.();
    },
  };
}
