import { clip } from "./util.mjs";

const ROLE_BY_TAG = { a: "link", button: "button", select: "combobox", textarea: "textbox" };
const ROLE_BY_TYPE = { checkbox: "checkbox", radio: "radio", submit: "button", button: "button", reset: "button", image: "button", range: "slider", file: "file", search: "searchbox" };
const TEXTISH = new Set(["", "text", "email", "tel", "search", "url", "number"]);
const USER_HINT = /user|e-?mail|login|account|identifier|phone|mobile/i;
const OTP_HINT = /one-time|otp|totp|2fa|mfa|verification|security code|auth\w* code|\bcode\b|\btoken\b/i;
const SUBMIT_HINT = /^(sign ?in|log ?in|login|continue|next|submit|verify|confirm|sign on|masuk|weiter|entrar|iniciar sesi[oó]n)\b/i;
const NOT_SUBMIT = /google|apple|facebook|microsoft|github|twitter|linkedin|\bsso\b|passkey|security key|forgot|reset|create|sign ?up|register|help|cancel|back|show|hide/i;

export const norm = value => String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase().replace(/[\s:*]+$/, "");

export function tabRole(e) {
  if (e.tag === "input") return ROLE_BY_TYPE[String(e.type ?? "").toLowerCase()] ?? "textbox";
  return ROLE_BY_TAG[e.tag] ?? e.tag;
}

export function elementKind(e) {
  if (!e) return "other";
  if (isPassword(e)) return "secure";
  return isTextInput(e) || e.tag === "textarea" ? "text" : "other";
}

const isPassword = e => e.tag === "input" && String(e.type ?? "").toLowerCase() === "password";
const isTextInput = e => e.tag === "input" && TEXTISH.has(String(e.type ?? "").toLowerCase());
const isFillable = e => isTextInput(e) || isPassword(e) || e.tag === "textarea" || e.tag === "select" || !["a", "button", "input"].includes(e.tag);
const shown = e => e.visible !== false;
const describe = e => `${e.index} ${tabRole(e)}${e.label ? ` "${clip(e.label, 50)}"` : ""}`;

export function pickElement(elements, target, purpose = "click") {
  const spec = typeof target === "string" ? { text: target } : target ?? {};
  const needle = norm(spec.text);
  if (!needle) throw new Error("Pass an element number from the latest state or its label text");
  let pool = elements.filter(e => purpose !== "fill" || isFillable(e));
  if (spec.role) pool = pool.filter(e => tabRole(e) === spec.role);
  const keys = e => [e.label, ...(purpose === "fill" ? [e.name, e.id] : [])].filter(Boolean).map(norm);
  for (const tier of [k => k === needle, k => k.startsWith(needle), k => k.includes(needle)]) {
    let found = pool.filter(e => keys(e).some(tier));
    if (!found.length) continue;
    if (found.some(shown)) found = found.filter(shown);
    if (spec.nth !== undefined) {
      if (!found[spec.nth]) throw new Error(`"${spec.text}" has ${found.length} matches, no nth ${spec.nth}`);
      return found[spec.nth];
    }
    if (new Set(found.map(e => `${tabRole(e)}|${norm(e.label)}|${e.href ?? ""}`)).size === 1) return found[0];
    throw new Error(`"${spec.text}" matches ${found.length} elements: ${found.slice(0, 6).map(describe).join("; ")}. Pass the number or { text, role, nth }`);
  }
  const words = needle.split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 3);
  const near = words.length ? pool.filter(e => shown(e) && keys(e).some(k => words.some(w => k.includes(w)))).slice(0, 4) : [];
  throw new Error(`No ${purpose === "fill" ? "field" : "element"} labeled "${spec.text}"${near.length ? `; similar: ${near.map(describe).join("; ")}` : ""}; read the state or tab.query("…")`);
}

const fieldText = e => [e.label, e.name, e.id, e.autocomplete].filter(Boolean).join(" ");

export function loginFields(elements) {
  const visible = elements.filter(shown);
  const password = visible.find(isPassword) ?? null;
  const otp = visible.find(e => isTextInput(e) && (String(e.autocomplete ?? "").includes("one-time-code") || OTP_HINT.test(fieldText(e)))) ?? null;
  const texts = visible.filter(e => isTextInput(e) && e !== otp);
  const user = texts.find(e => /username|email/.test(String(e.autocomplete ?? "")))
    ?? texts.find(e => String(e.type ?? "").toLowerCase() === "email")
    ?? texts.find(e => USER_HINT.test(fieldText(e)))
    ?? (password ? [...texts].reverse().find(e => e.index < password.index && password.index - e.index <= 3) : null)
    ?? null;
  return { password, user: password && user && user.index > password.index ? null : user, otp };
}

export function findSubmit(elements, afterIndex) {
  const candidates = elements.filter(e => shown(e) && !NOT_SUBMIT.test(e.label ?? "")
    && (tabRole(e) === "button" || (e.tag !== "a" && !isFillable(e)) || SUBMIT_HINT.test(norm(e.label))));
  const named = candidates.filter(e => SUBMIT_HINT.test(norm(e.label)));
  const after = list => list.find(e => e.index > afterIndex);
  return after(named) ?? after(candidates.filter(e => String(e.type ?? "").toLowerCase() === "submit")) ?? named[0] ?? null;
}

export function textChanges(previous, current, { maxLines = 8 } = {}) {
  const lines = text => {
    const all = String(text ?? "").split("\n").map(l => l.replace(/\s+/g, " ").trim()).filter(Boolean);
    return String(text ?? "").length >= 19_990 ? all.slice(0, -1) : all;
  };
  const counts = new Map();
  for (const line of lines(previous)) counts.set(line, (counts.get(line) ?? 0) + 1);
  const added = [];
  for (const line of lines(current)) {
    const c = counts.get(line);
    if (c) counts.set(line, c - 1); else added.push(line);
  }
  const removed = [...counts.values()].reduce((sum, c) => sum + c, 0);
  const out = added.slice(0, maxLines).map(line => `Text + ${clip(line, 200)}`);
  if (added.length > maxLines) out.push(`Text + … ${added.length - maxLines} more lines (tab.read())`);
  if (removed) out.push(`Text - ${removed} line${removed === 1 ? "" : "s"}`);
  return out;
}

export function compactText(text) {
  return String(text ?? "").split("\n").map(l => l.replace(/[ \t ]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function imageSize(bytes) {
  const b = Buffer.from(bytes);
  if (b.length > 24 && b[0] === 0x89) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) { i++; continue; }
    const marker = b[i + 1];
    if (marker >= 0xc0 && marker <= 0xc3) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}
