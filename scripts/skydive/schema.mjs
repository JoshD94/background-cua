const DESTRUCTIVE_RE = /\b(send|post|publish|tweet|reply|pay|purchase|checkout|buy now|place order|confirm order|submit order|delete|remove forever|erase|trash|transfer|wire|deactivate|close account|sign out|log out|reset password)\b/i;
const VISUAL_GOAL_RE = /\b(look at|what color|what does .* look like|what is this|what's on|explain this|tell me|read this|summarize this|help me|on my screen|this page|this app|screenshot|canvas|draw|circle|arrow|box|bubble|diagram|chart|graph|image|picture|photo|icon|highlight|annotate|point to|where is)\b/i;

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
  [/\bcalculator\b/i, "Calculator"],
  [/\bnotes?\b/i, "Notes"],
  [/\bfinder\b/i, "Finder"],
  [/\bsystem\s+settings\b/i, "System Settings"],
  [/\bwhatsapp\b/i, "WhatsApp"],
  [/\bmessages\b/i, "Messages"],
  [/\bslack\b/i, "Slack"],
  [/\bcalendar\s+app\b/i, "Calendar"],
];

export const OVERLAY_OPS = new Set(["draw", "bubble", "clear_overlay", "write_screen"]);

export const SYSTEM_PROMPT = [
  "You are Live Skydive, a real-time macOS voice+screen companion and background GUI engine.",
  "Output ONLY compact NDJSON (one JSON object per line, NO markdown fences, NO prose, NO tool calls).",
  "Each line is one action:",
  '{"op":"draw","shape":"circle"|"box"|"arrow"|"point","x":0..1000,"y":0..1000,"r":int,"w":int,"h":int,"x2":0..1000,"y2":0..1000,"label":str,"color":"coral"|"amber"|"cyan"|"green"}',
  '{"op":"bubble","text":str,"x":0..1000,"y":0..1000,"title":str}',
  '{"op":"write_screen","text":str}',
  '{"op":"clear_overlay"}',
  '{"op":"click_el"|"fill_el"|"select_el"|"check_el"|"click_xy"|"type_text"|"press_key"|"scroll"|"open_url"|"use_tab"|"switch_app"|"login"|"annotate"|"wait"|"confirm"|"done","el":int,"text":str,"value":str,"checked":bool,"x":int,"y":int,"direction":"up"|"down"|"left"|"right","pages":num,"url":str,"query":str,"app":str,"label":str,"ms":int,"reason":str,"summary":str,"c":0..1}.',
  "Rules:",
  "1. Emit immediate visual actions FIRST (draw/bubble/write_screen) on their own lines so they appear on screen instantly while you stream.",
  "2. Use normalized 0..1000 screen coordinates (0,0 top-left; 1000,1000 bottom-right) for draw and bubble.",
  "3. For questions or explanations about the screen, emit a concise bubble (1-3 short sentences) and draw a circle/arrow if pointing to a specific spot, then done.",
  "4. For writing/dictating onto the user's current focused field, emit write_screen (NEVER auto-submit/send).",
  "5. For background browser/app tasks, prefer closed-candidate element IDs (click_el/fill_el/select_el/check_el) and batch consecutive steps.",
  "6. NEVER execute Send, Post, Publish, Pay, Purchase, Checkout, Delete, or password/2FA/CAPTCHA actions: emit op:\"confirm\" with reason instead.",
  "7. End with {\"op\":\"done\",\"summary\":str,\"c\":0..1} when satisfied. Omit optional fields.",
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
  const clipped = String(stateText ?? "").slice(0, 5500);
  if (clipped) parts.push(`State:\n${clipped}`);
  return parts.join("\n");
}
