import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const SECRETS_DIR = path.join(os.homedir(), ".config/agent-setup/secrets/personal");
const DEFAULT_VOICE_ID = "CwhRBWXzGAHq8TQ4Fs17";

function readSecret(envKey, filename) {
  if (process.env[envKey]) return process.env[envKey].trim();
  const full = path.join(SECRETS_DIR, filename);
  if (existsSync(full)) return readFileSync(full, "utf8").trim();
  return null;
}

export async function synthesizeElevenLabs(text, {
  outPath,
  voiceId = DEFAULT_VOICE_ID,
  modelId = "eleven_flash_v2_5",
  apiKey = readSecret("ELEVENLABS_API_KEY", "elevenlabs-api-key"),
} = {}) {
  if (!apiKey) throw new Error("Missing ElevenLabs API key (ELEVENLABS_API_KEY or secrets/personal/elevenlabs-api-key)");
  const t0 = performance.now();
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
      "content-type": "application/json",
      accept: "audio/mpeg",
    },
    body: JSON.stringify({
      text: String(text),
      model_id: modelId,
      voice_settings: { stability: 0.45, similarity_boost: 0.75 },
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`ElevenLabs TTS HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (outPath) {
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, bytes);
  }
  return { path: outPath ?? null, bytes: bytes.length, ms: Math.round(performance.now() - t0), voiceId, modelId };
}

function contentTypeForAudio(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".wav") return "audio/wav";
  if (ext === ".m4a" || ext === ".mp4") return "audio/mp4";
  if (ext === ".ogg") return "audio/ogg";
  return "audio/mpeg";
}

export async function transcribeDeepgram(audioPath, {
  model = "nova-3",
  apiKey = readSecret("DEEPGRAM_API_KEY", "deepgram-api-key"),
} = {}) {
  if (!apiKey) throw new Error("Missing Deepgram API key (DEEPGRAM_API_KEY or secrets/personal/deepgram-api-key)");
  const bytes = readFileSync(audioPath);
  const t0 = performance.now();
  const res = await fetch(`https://api.deepgram.com/v1/listen?model=${encodeURIComponent(model)}&smart_format=true&punctuate=true`, {
    method: "POST",
    headers: {
      authorization: `Token ${apiKey}`,
      "content-type": contentTypeForAudio(audioPath),
    },
    body: bytes,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Deepgram STT HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  const data = await res.json();
  const alt = data?.results?.channels?.[0]?.alternatives?.[0] ?? {};
  return {
    text: String(alt.transcript ?? "").trim(),
    confidence: typeof alt.confidence === "number" ? alt.confidence : null,
    ms: Math.round(performance.now() - t0),
    provider: `deepgram:${model}`,
  };
}

export function transcribeAppleSpeech(audioPath, { helperPath = path.join(os.homedir(), ".local/bin/skydive-stt") } = {}) {
  return new Promise((resolve, reject) => {
    if (!existsSync(helperPath)) return reject(new Error(`Apple Speech helper not installed at ${helperPath}`));
    const t0 = performance.now();
    execFile(helperPath, [audioPath], { timeout: 15_000 }, (error, stdout, stderr) => {
      if (error) return reject(new Error(`Apple Speech failed: ${String(stderr || error.message).trim()}`));
      resolve({
        text: String(stdout ?? "").trim(),
        confidence: null,
        ms: Math.round(performance.now() - t0),
        provider: "apple-speech",
      });
    });
  });
}

export async function transcribeAudio(audioPath, { provider = "auto" } = {}) {
  if (!existsSync(audioPath)) throw new Error(`Audio file not found: ${audioPath}`);
  if (provider === "apple") return transcribeAppleSpeech(audioPath);
  if (provider === "deepgram") return transcribeDeepgram(audioPath);
  if (process.platform === "darwin" && existsSync(path.join(os.homedir(), ".local/bin/skydive-stt"))) {
    try { return await transcribeAppleSpeech(audioPath); } catch {}
  }
  return transcribeDeepgram(audioPath);
}

export function speakStatus(text) {
  if (process.platform !== "darwin") return Promise.resolve(false);
  return new Promise(resolve => {
    execFile("/usr/bin/say", ["-r", "210", String(text).slice(0, 220)], { timeout: 10_000 }, error => resolve(!error));
  });
}

export function createSteerController({ doubleEscWindowMs = 450, now = Date.now } = {}) {
  let aborted = false;
  let abortReason = null;
  let lastEscAt = 0;
  const steerQueue = [];
  const listeners = new Set();

  function abort(reason = "stopped by user") {
    if (aborted) return;
    aborted = true;
    abortReason = reason;
    for (const fn of listeners) { try { fn({ type: "abort", reason }); } catch {} }
  }

  function steer(text) {
    const clean = String(text ?? "").trim();
    if (!clean) return;
    if (/^(stop|cancel|abort|halt|esc)$/i.test(clean)) {
      abort(`voice command "${clean}"`);
      return;
    }
    steerQueue.push(clean);
    for (const fn of listeners) { try { fn({ type: "steer", text: clean }); } catch {} }
  }

  function feedKey(chunk) {
    const str = String(chunk ?? "");
    if (str === "\u0003") { abort("Ctrl-C"); return true; }
    if (str === "\u001b") {
      const ts = now();
      if (ts - lastEscAt <= doubleEscWindowMs) {
        abort("double-Escape emergency stop");
        return true;
      }
      lastEscAt = ts;
    }
    return false;
  }

  function drainSteer() {
    return steerQueue.splice(0, steerQueue.length);
  }

  return {
    get aborted() { return aborted; },
    get abortReason() { return abortReason; },
    abort,
    steer,
    feedKey,
    drainSteer,
    onEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
