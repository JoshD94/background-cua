const DESTRUCTIVE_RE = /\b(send|post|publish|tweet|reply|pay|purchase|checkout|buy now|place order|confirm order|submit order|delete|remove forever|erase|trash|transfer|wire|deactivate|close account|sign out|log out|reset password)\b/i;
const VISUAL_GOAL_RE = /\b(look at|what color|what does .* look like|screenshot|canvas|draw|diagram|chart|graph|image|picture|photo|icon|highlight|annotate|point to|where is)\b/i;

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

export const SYSTEM_PROMPT = [
  "You are Background Skydive, a TypeSafe-Jev-style System-1 GUI decision engine controlling macOS apps and Brave tabs silently in the background.",
  "Output ONLY one compact JSON object with NO markdown fences, NO prose, NO tool calls:",
  '{"actions":[{"op":"click_el"|"fill_el"|"select_el"|"check_el"|"click_xy"|"type_text"|"press_key"|"scroll"|"open_url"|"use_tab"|"switch_app"|"login"|"annotate"|"wait"|"confirm"|"done","el":int,"text":str,"value":str,"checked":bool,"x":int,"y":int,"direction":"up"|"down"|"left"|"right","pages":num,"url":str,"query":str,"app":str,"label":str,"ms":int,"reason":str,"summary":str}],"c":0..1}.',
  "Rules:",
  "1. Prefer closed-candidate element IDs (click_el/fill_el/select_el/check_el) from the Elements list over click_xy. Only use click_xy (0..1000 normalized) when an image is attached and the target is missing from Elements.",
  "2. Batch consecutive obvious steps in one turn (e.g. fill_el + fill_el + click_el) to minimize latency.",
  "3. Omit optional fields; omit reason except on confirm.",
  "4. NEVER execute Send, Post, Publish, Pay, Purchase, Checkout, Delete, or password/2FA/CAPTCHA actions: emit op:\"confirm\" with a short reason instead.",
  "5. When the goal is satisfied and verified in the current state, emit op:\"done\" with a 1-sentence summary.",
  "6. Set c (0..1) honestly; set c < 0.70 if unsure or visually ambiguous.",
].join(" ");

export function extractJsonDecision(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const fenced = /```(?:json)?\s*(\{[\s\S]*?\})\s*```/i.exec(text);
  const candidate = fenced ? fenced[1] : (/\{[\s\S]*\}/.exec(text)?.[0] ?? null);
  if (!candidate) return null;
  try {
    const parsed = JSON.parse(candidate);
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.actions)) return null;
    const confidence = typeof parsed.c === "number"
      ? parsed.c
      : (typeof parsed.confidence === "number" ? parsed.confidence : 0.8);
    return { actions: parsed.actions, c: Math.max(0, Math.min(1, confidence)) };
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

export function formatObservationPrompt({ goal, targetLabel, stateText, history = [], steerNotes = [], step = 1, hasImage = false }) {
  const parts = [`Goal: ${goal}`];
  if (steerNotes.length) parts.push(`Live user steering: ${steerNotes.join(" | ")}`);
  parts.push(`Step ${step} · Target: ${targetLabel}${hasImage ? " (screenshot attached)" : ""}`);
  if (history.length) {
    const recent = history.slice(-4).map(h => `s${h.step}:${h.op}${h.el !== undefined ? `(${h.el})` : ""}=${h.ok ? "ok" : `err:${h.error}`}`);
    parts.push(`Recent: ${recent.join("; ")}`);
  }
  const clipped = String(stateText ?? "").slice(0, 6500);
  parts.push(`State:\n${clipped}`);
  return parts.join("\n");
}
