export const textOf = result => (result?.content ?? []).filter(i => i?.type === "text").map(i => i.text ?? "").join("\n");
export const imagesOf = result => (result?.content ?? []).filter(i => i?.type === "image" && typeof i.data === "string");
export const isObject = v => v !== null && typeof v === "object" && !Array.isArray(v);
export const isLabel = v => typeof v === "string" || (isObject(v) && typeof v.text === "string");
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function clip(value, n) {
  const s = String(value ?? "").replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

export function pick(source, keys) {
  const out = {};
  for (const [from, to = from] of keys.map(k => [].concat(k))) if (source?.[from] !== undefined) out[to] = source[from];
  return out;
}
