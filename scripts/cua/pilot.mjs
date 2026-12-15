import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { sleep } from "./util.mjs";

const DEFAULT_MODEL = "models/gemini-4-live";
const DEFAULT_KEY_PATH = path.join(os.homedir(), ".config/agent-setup/secrets/personal/gemini-api-key");
const LIVE_WS_BASE = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

const MEDIA_RES = {
  low: "MEDIA_RESOLUTION_LOW",
  medium: "MEDIA_RESOLUTION_MEDIUM",
  high: "MEDIA_RESOLUTION_HIGH",
};

export function resolveGeminiApiKey(explicit) {
  if (explicit) return String(explicit).trim();
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  if (existsSync(DEFAULT_KEY_PATH)) return readFileSync(DEFAULT_KEY_PATH, "utf8").trim();
  throw new Error(`pilot needs a Gemini API key in GEMINI_API_KEY or ${DEFAULT_KEY_PATH}`);
}

export function pilotToolDeclarations() {
  return [{
    functionDeclarations: [
      {
        name: "click",
        description: "Click a point on the window (0..1000 normalized x,y where 0,0 is top-left and 1000,1000 is bottom-right)",
        parameters: {
          type: "OBJECT",
          properties: {
            x: { type: "INTEGER" },
            y: { type: "INTEGER" },
            button: { type: "STRING", description: "left, right, or middle (default left)" },
            count: { type: "INTEGER", description: "1 single, 2 double, 3 triple (default 1)" },
          },
          required: ["x", "y"],
        },
      },
      {
        name: "hover",
        description: "Move pointer over (x,y) on 0..1000 grid without clicking",
        parameters: {
          type: "OBJECT",
          properties: { x: { type: "INTEGER" }, y: { type: "INTEGER" } },
          required: ["x", "y"],
        },
      },
      {
        name: "drag",
        description: "Drag from (from_x, from_y) to (to_x, to_y) on 0..1000 grid",
        parameters: {
          type: "OBJECT",
          properties: {
            from_x: { type: "INTEGER" },
            from_y: { type: "INTEGER" },
            to_x: { type: "INTEGER" },
            to_y: { type: "INTEGER" },
            button: { type: "STRING" },
          },
          required: ["from_x", "from_y", "to_x", "to_y"],
        },
      },
      {
        name: "scroll",
        description: "Scroll at (x,y) on 0..1000 grid in direction up/down/left/right",
        parameters: {
          type: "OBJECT",
          properties: {
            x: { type: "INTEGER" },
            y: { type: "INTEGER" },
            direction: { type: "STRING", description: "up, down, left, or right" },
            pages: { type: "NUMBER", description: "Pages to scroll (default 1)" },
          },
          required: ["x", "y", "direction"],
        },
      },
      {
        name: "type_text",
        description: "Type literal text into the currently focused field",
        parameters: {
          type: "OBJECT",
          properties: { text: { type: "STRING" } },
          required: ["text"],
        },
      },
      {
        name: "press_key",
        description: "Press a key or shortcut (e.g. Return, Tab, Escape, BackSpace, super+a, super+c, super+v, Up, Down)",
        parameters: {
          type: "OBJECT",
          properties: { key: { type: "STRING" } },
          required: ["key"],
        },
      },
      {
        name: "wait",
        description: "Wait for UI loading or animation before taking the next frame",
        parameters: {
          type: "OBJECT",
          properties: { ms: { type: "INTEGER", description: "Milliseconds to wait (100..2000)" } },
          required: ["ms"],
        },
      },
      {
        name: "done",
        description: "Goal is complete and visually verified on the latest frame",
        parameters: {
          type: "OBJECT",
          properties: { summary: { type: "STRING" } },
          required: ["summary"],
        },
      },
      {
        name: "stuck",
        description: "Stop immediately when blocked, needing human confirmation (send/post/pay/delete), or seeing login/password/2FA/CAPTCHA",
        parameters: {
          type: "OBJECT",
          properties: { reason: { type: "STRING" } },
          required: ["reason"],
        },
      },
    ],
  }];
}

function buildSystemInstruction(allowDestructive) {
  const safety = allowDestructive
    ? "Call stuck(reason) if you hit a password/2FA/CAPTCHA prompt or cannot reach the goal."
    : "Never click final Send, Post, Publish, Pay, Checkout, Purchase, or Delete confirmations, and never enter passwords/2FA/CAPTCHAs — call stuck(reason) right before them.";
  return [
    "You are an ultra-fast background GUI pilot operating a macOS window or browser tab.",
    "Every screenshot uses normalized 0..1000 coordinates where (0,0) is top-left and (1000,1000) is bottom-right.",
    "Never speak or explain; immediately emit one or more tool calls per turn.",
    "When multiple consecutive actions are obvious on the current screen (such as clicking an input, typing text, and pressing Return), emit them together as parallel tool calls in order.",
    "Verify the result on the updated frame before calling done(summary).",
    safety,
  ].join(" ");
}

export async function runPilot({
  goal,
  capture,
  execute,
  options = {},
  WebSocketImpl = globalThis.WebSocket,
}) {
  if (typeof goal !== "string" || !goal.trim()) {
    throw new Error("pilot(goal) requires a non-empty goal string");
  }
  if (typeof WebSocketImpl !== "function") {
    throw new Error("pilot requires WebSocket support (Node 22+)");
  }

  const apiKey = resolveGeminiApiKey(options.apiKey);
  const model = options.model
    ? (options.model.startsWith("models/") ? options.model : `models/${options.model}`)
    : DEFAULT_MODEL;
  const maxSteps = Math.max(1, Math.min(options.maxSteps ?? 20, 60));
  const maxMs = Math.max(2000, Math.min(options.maxMs ?? 25_000, 120_000));
  const settleMs = Math.max(0, Math.min(options.settleMs ?? 80, 2000));
  const detail = MEDIA_RES[String(options.detail ?? "low").toLowerCase()] ?? MEDIA_RES.low;
  const thinkingLevel = String(options.thinking ?? "MINIMAL").toUpperCase();
  const startedAt = performance.now();
  const trace = [];
  let lastShot = await capture();

  const url = `${LIVE_WS_BASE}?key=${encodeURIComponent(apiKey)}`;

  return new Promise((resolve, reject) => {
    const ws = new WebSocketImpl(url);
    let settled = false;
    let stepCount = 0;
    let turnStartedAt = 0;
    let setupDone = false;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      try { ws.close(); } catch {}
      if (err) reject(err); else resolve(value);
    };

    const deadlineTimer = setTimeout(() => {
      finish(null, {
        ok: false,
        status: "timeout",
        summary: `pilot timed out after ${Math.round(performance.now() - startedAt)} ms (${stepCount} steps)`,
        steps: stepCount,
        ms: Math.round(performance.now() - startedAt),
        trace,
        lastShot,
      });
    }, maxMs);

    ws.onopen = () => {
      const generationConfig = {
        responseModalities: ["AUDIO"],
        mediaResolution: detail,
      };
      if (thinkingLevel !== "DEFAULT") {
        generationConfig.thinkingConfig = { thinkingLevel };
      }
      ws.send(JSON.stringify({
        setup: {
          model,
          systemInstruction: { parts: [{ text: buildSystemInstruction(Boolean(options.allowDestructive)) }] },
          generationConfig,
          tools: pilotToolDeclarations(),
        },
      }));
    };

    ws.onmessage = async ev => {
      if (settled) return;
      try {
        const raw = typeof ev.data === "string" ? ev.data : await ev.data.text();
        const msg = JSON.parse(raw);

        if (msg.setupComplete && !setupDone) {
          setupDone = true;
          turnStartedAt = performance.now();
          ws.send(JSON.stringify({
            clientContent: {
              turns: [{
                role: "user",
                parts: [
                  { inlineData: { mimeType: lastShot.mimeType, data: lastShot.base64 } },
                  { text: `Goal: ${goal}` },
                ],
              }],
              turnComplete: true,
            },
          }));
          return;
        }

        if (!msg.toolCall?.functionCalls?.length) return;

        const modelMs = Math.round(performance.now() - turnStartedAt);
        const calls = msg.toolCall.functionCalls;
        const responses = [];

        for (let i = 0; i < calls.length; i++) {
          const call = calls[i];
          const args = call.args ?? {};
          if (call.name === "done") {
            trace.push({ step: stepCount + 1, action: "done", args, modelMs, execMs: 0 });
            return finish(null, {
              ok: true,
              status: "done",
              summary: String(args.summary ?? "done"),
              steps: stepCount,
              ms: Math.round(performance.now() - startedAt),
              trace,
              lastShot,
            });
          }
          if (call.name === "stuck") {
            trace.push({ step: stepCount + 1, action: "stuck", args, modelMs, execMs: 0 });
            return finish(null, {
              ok: false,
              status: "stuck",
              summary: String(args.reason ?? "stuck"),
              steps: stepCount,
              ms: Math.round(performance.now() - startedAt),
              trace,
              lastShot,
            });
          }

          stepCount++;
          const execStart = performance.now();
          let outcome = { ok: true };
          try {
            if (call.name === "wait") {
              const waitMs = Math.max(50, Math.min(Number(args.ms) || 300, 2000));
              await sleep(waitMs);
              outcome = { ok: true, waited_ms: waitMs };
            } else {
              const res = await execute(call.name, args, lastShot);
              outcome = typeof res === "object" && res !== null ? res : { ok: true, result: String(res ?? "ok") };
            }
          } catch (error) {
            outcome = { ok: false, error: String(error?.message ?? error) };
          }
          const execMs = Math.round(performance.now() - execStart);
          trace.push({ step: stepCount, action: call.name, args, modelMs: i === 0 ? modelMs : 0, execMs, ok: outcome.ok !== false });
          responses.push({ id: call.id, name: call.name, response: outcome });

          if (stepCount >= maxSteps) {
            lastShot = await capture().catch(() => lastShot);
            return finish(null, {
              ok: false,
              status: "max_steps",
              summary: `pilot reached maxSteps (${maxSteps}) without calling done`,
              steps: stepCount,
              ms: Math.round(performance.now() - startedAt),
              trace,
              lastShot,
            });
          }
        }

        if (settleMs > 0) await sleep(settleMs);
        const capStart = performance.now();
        lastShot = await capture();
        const capMs = Math.round(performance.now() - capStart);
        if (trace.length) trace[trace.length - 1].captureMs = capMs;

        const lastResp = responses[responses.length - 1];
        lastResp.parts = [{ inlineData: { mimeType: lastShot.mimeType, data: lastShot.base64 } }];

        turnStartedAt = performance.now();
        ws.send(JSON.stringify({ toolResponse: { functionResponses: responses } }));
      } catch (error) {
        finish(error);
      }
    };

    ws.onerror = error => {
      finish(new Error(`pilot WebSocket error: ${error?.message ?? "connection failed"}`));
    };

    ws.onclose = ev => {
      if (!settled) {
        finish(new Error(`pilot WebSocket closed unexpectedly (code=${ev?.code ?? "?"}${ev?.reason ? `: ${ev.reason}` : ""})`));
      }
    };
  });
}
