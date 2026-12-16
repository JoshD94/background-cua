const DESTRUCTIVE_RE = /\b(send|publish|pay now|purchase|checkout|buy now|place order|confirm order|submit order|delete|erase all|wire money|transfer funds|deactivate account|close account|reset password)\b/i;
const VISUAL_GOAL_RE = /\b(look at|what color|what does .* look like|what is this|what's on my screen|what is on my screen|explain this|read this|summarize this|on my screen|screenshot|canvas|draw|circle|arrow|box|diagram|chart|graph|image|picture|photo|icon|highlight|annotate|point to|where is)\b/i;

const KNOWN_SITES = [
  [/\bhacker\s*news\b/i, "https://news.ycombinator.com"],
  [/\bgoogle\s*scholar\b/i, "https://scholar.google.com"],
  [/\bgithub\b/i, "https://github.com"],
  [/\bgmail\b/i, "https://mail.google.com"],
  [/\bgoogle\s*calendar\b/i, "https://calendar.google.com"],
  [/\bgoogle\s*docs?\b/i, "https://docs.google.com"],
  [/\bwikipedia\b/i, "https://en.wikipedia.org"],
  [/\bexample\.com\b|\bexample\s+dot\s+com\b/i, "https://example.com"],
  [/\bhttpbin\b/i, "https://httpbin.org/forms/post"],
];

const KNOWN_APPS = [
  [/\bbrave(\s+browser)?\b/i, "Brave Browser"],
  [/\bcalculator\b/i, "Calculator"],
  [/\bnotes?\b/i, "Notes"],
  [/\bfinder\b/i, "Finder"],
  [/\bsystem\s+settings\b/i, "System Settings"],
  [/\bwhatsapp\b/i, "WhatsApp"],
  [/\bmessages\b/i, "Messages"],
  [/\bslack\b/i, "Slack"],
  [/\bcalendar\s+app\b/i, "Calendar"],
];

export const OVERLAY_OPS = new Set(["draw", "bubble", "clear_overlay", "write_screen", "focus_app"]);

export const SYSTEM_PROMPT = [
  "You are Live Skydive, an ultra-fast macOS voice companion. Output ONLY compact NDJSON (one JSON object per line, no fences, no prose).",
  'Ops: {"op":"focus_app","app":str} | {"op":"draw","shape":"circle"|"box"|"arrow"|"point","x":0..1000,"y":0..1000,"r":int,"w":int,"h":int,"x2":int,"y2":int,"label":str,"color":"coral"|"amber"|"cyan"|"green"} | {"op":"bubble","text":str,"x":int,"y":int} | {"op":"write_screen","text":str} | {"op":"clear_overlay"} | {"op":"click_el"|"fill_el"|"select_el"|"check_el"|"click_xy"|"type_text"|"press_key"|"scroll"|"open_url"|"use_tab"|"switch_app"|"login"|"annotate"|"wait"|"confirm"|"done",...}.',
  "Rules:",
  "1. Act immediately with zero friction. NEVER ask confirm to open/switch/focus apps (use focus_app), open/switch tabs, scroll, click normal controls, fill fields, type, draw, or answer questions.",
  "2. ONLY emit confirm for truly irreversible high-stakes actions: paying/purchasing/checkout, permanently deleting data/accounts, or sending an email/message to someone.",
  "3. Emit at most ONE concise bubble (1-2 short sentences) when answering or explaining; omit bubbles for simple actions like focusing an app.",
  "4. Emit visual/screen ops FIRST (focus_app/draw/bubble/write_screen) on their own line so they execute instantly while streaming.",
  "5. For background browser/app tasks, prefer element IDs (click_el/fill_el/select_el/check_el) and batch consecutive steps.",
  '6. End with {"op":"done","summary":str,"c":0..1}.',
].join(" ");

export function isOverlayOp(op) {
  return OVERLAY_OPS.has(String(op ?? ""));
}

export function parseNdjsonActionLine(line) {
  const trimmed = String(line ?? "").trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || typeof parsed.op !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function extractJsonDecision(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const unfenced = text.replace(/^```(?:json|ndjson)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();

  try {
    const parsed = JSON.parse(unfenced);
    if (parsed && typeof parsed === "object") {
      if (Array.isArray(parsed.actions)) {
        const confidence = typeof parsed.c === "number"
          ? parsed.c
          : (typeof parsed.confidence === "number" ? parsed.confidence : 0.85);
        return { actions: parsed.actions, c: Math.max(0, Math.min(1, confidence)) };
      }
      if (typeof parsed.op === "string") {
        const confidence = typeof parsed.c === "number" ? parsed.c : 0.88;
        return { actions: [parsed], c: Math.max(0, Math.min(1, confidence)) };
      }
    }
  } catch {}

  const actions = [];
  let confidence = 0.88;
  for (const line of unfenced.split(/\r?\n/)) {
    const act = parseNdjsonActionLine(line);
    if (act) {
      if (typeof act.c === "number") confidence = act.c;
      actions.push(act);
    }
  }
  if (actions.length) {
    return { actions, c: Math.max(0, Math.min(1, confidence)) };
  }

  const candidate = /\{[\s\S]*\}/.exec(unfenced)?.[0] ?? null;
  if (!candidate) return null;
  try {
    const parsed = JSON.parse(candidate);
    if (!parsed || typeof parsed !== "object") return null;
    if (Array.isArray(parsed.actions)) {
      const c = typeof parsed.c === "number"
        ? parsed.c
        : (typeof parsed.confidence === "number" ? parsed.confidence : 0.85);
      return { actions: parsed.actions, c: Math.max(0, Math.min(1, c)) };
    }
    if (typeof parsed.op === "string") {
      return { actions: [parsed], c: typeof parsed.c === "number" ? Math.max(0, Math.min(1, parsed.c)) : 0.88 };
    }
    return null;
  } catch {
    return null;
  }
}

export function isDestructiveAction(action, elements = []) {
  if (!action || typeof action !== "object") return null;
  if (action.op === "confirm") return action.reason || "confirmation required";
  if (action.op === "click_el" && Number.isInteger(action.el)) {
    const el = elements.find(e => e.index === action.el);
    const label = `${el?.label ?? ""} ${el?.text ?? ""} ${el?.value ?? ""}`.trim();
    if (label && DESTRUCTIVE_RE.test(label)) {
      return `Refused destructive click on element ${action.el} ("${label.slice(0, 60)}") without approval`;
    }
  }
  if (action.op === "press_key" && /^(cmd|super|meta)\+backspace$/i.test(String(action.key ?? ""))) {
    return `Refused destructive shortcut ${action.key} without approval`;
  }
  return null;
}

export function goalNeedsVision(goal) {
  return VISUAL_GOAL_RE.test(String(goal ?? ""));
}

export function extractEarlyTarget(partialText) {
  const text = String(partialText ?? "").trim();
  if (!text) return null;
  const cleaned = text.replace(/\S+@\S+/g, " ");
  const urlMatch = /\bhttps?:\/\/[^\s"'<>]+/i.exec(cleaned);
  if (urlMatch) return { kind: "url", value: urlMatch[0].replace(/[.,;:!?)]+$/, "") };
  for (const [re, url] of KNOWN_SITES) {
    if (re.test(cleaned)) return { kind: "url", value: url };
  }
  for (const [re, app] of KNOWN_APPS) {
    if (re.test(cleaned)) return { kind: "app", value: app };
  }
  return null;
}

export function parseElementsFromState(stateText) {
  const elements = [];
  for (const line of String(stateText ?? "").split("\n")) {
    const m = /^(\d+)\s+([a-z0-9_-]+)(?:\s+"([^"]*)")?(.*)$/i.exec(line.trim());
    if (!m) continue;
    elements.push({
      index: Number(m[1]),
      role: m[2],
      label: m[3] ?? "",
      rest: m[4]?.trim() ?? "",
    });
  }
  return elements;
}

export function formatObservationPrompt({
  goal,
  targetLabel,
  stateText,
  history = [],
  steerNotes = [],
  liveContext = [],
  step = 1,
  hasImage = false,
}) {
  const parts = [`Goal: ${goal}`];
  if (liveContext.length) {
    const recentTurns = liveContext.slice(-4).map(t => `U:${t.user} -> ${t.summary}`).join(" | ");
    parts.push(`Session: ${recentTurns}`);
  }
  if (steerNotes.length) parts.push(`Live steering: ${steerNotes.join(" | ")}`);
  parts.push(`Step ${step} · Target: ${targetLabel}${hasImage ? " (live screen attached)" : ""}`);
  if (history.length) {
    const recent = history.slice(-4).map(h => `s${h.step}:${h.op}${h.el !== undefined ? `(${h.el})` : ""}=${h.ok ? "ok" : `err:${h.error}`}`);
    parts.push(`Recent: ${recent.join("; ")}`);
  }
  const clipped = String(stateText ?? "").slice(0, 5000);
  if (clipped) parts.push(`State:\n${clipped}`);
  return parts.join("\n");
}
