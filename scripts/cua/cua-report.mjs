#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { defaultLogDir, localDay } from "./calllog.mjs";

const USAGE = "usage: cua-report [--days N | FROM [TO]] [--dir DIR]   (dates YYYY-MM-DD, default: last 3 days)";

export function parseArgs(argv, today = new Date()) {
  const args = [...argv];
  let dir = defaultLogDir(), days = 3, from = null, to = null;
  while (args.length) {
    const a = args.shift();
    if (a === "--dir") dir = args.shift();
    else if (a === "--days") days = Number(args.shift());
    else if (/^\d{4}-\d{2}-\d{2}$/.test(a)) { if (from) to = a; else from = a; }
    else throw new Error(USAGE);
  }
  if (!from) from = localDay(new Date(today.getTime() - (days - 1) * 86_400_000));
  return { dir, from, to: to ?? localDay(today) };
}

export function readEntries(dir, from, to) {
  const out = [];
  let names = [];
  try { names = readdirSync(dir); } catch {}
  for (const name of names.sort()) {
    const day = /^cua-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)?.[1];
    if (!day || day < from || day > to) continue;
    for (const line of readFileSync(path.join(dir, name), "utf8").split("\n")) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch {}
    }
  }
  return out;
}

const pct = (n, d) => d ? `${Math.round(100 * n / d)}%` : "-";
function quantile(values, q) {
  if (!values.length) return "-";
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}
const table = (head, rows) => rows.length ? [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map(r => `| ${r.join(" | ")} |`)].join("\n") : "(none)";

function groupBy(calls, keysOf) {
  const groups = new Map();
  for (const call of calls) for (const key of keysOf(call)) {
    const g = groups.get(key) ?? { n: 0, error: 0, refused: 0, timeout: 0, ms: [] };
    g.n++;
    if (call.outcome !== "ok") g[call.outcome === "timeout" ? "timeout" : call.outcome === "refused" ? "refused" : "error"]++;
    g.ms.push(call.ms);
    groups.set(key, g);
  }
  return [...groups].sort((a, b) => b[1].n - a[1].n);
}

const rateRows = (groups, limit) => groups.slice(0, limit).map(([key, g]) => [key, g.n, pct(g.error, g.n), pct(g.timeout, g.n), pct(g.refused, g.n), quantile(g.ms, 0.5), quantile(g.ms, 0.95)]);
const RATE_HEAD = ["", "calls", "error", "timeout", "refused", "p50 ms", "p95 ms"];

export function report(entries, { from, to }) {
  const calls = entries.filter(e => e.tool);
  const native = entries.filter(e => e.src === "ocu");
  const events = [...calls.flatMap(c => c.events ?? []), ...native];
  const count = name => events.filter(e => e.ev === name);
  const sessions = new Set(calls.map(c => c.session));
  const lines = [`# cua report ${from} → ${to}`, ""];
  if (!calls.length && !native.length) return `${lines.join("\n")}No calls logged.\n`;
  const outcomes = ["ok", "error", "timeout", "refused"].map(o => `${o} ${calls.filter(c => c.outcome === o).length}`).join(" · ");
  const clients = [...new Set(calls.map(c => c.client))].map(h => `${h} ${calls.filter(c => c.client === h).length}`).join(", ");
  const tokens = calls.map(c => c.tokens ?? 0);
  lines.push(`${calls.length} calls in ${sessions.size} sessions (${clients}) · ${outcomes}`);
  lines.push(`duration p50 ${quantile(calls.map(c => c.ms), 0.5)} ms, p95 ${quantile(calls.map(c => c.ms), 0.95)} ms · output tokens p50 ${quantile(tokens, 0.5)}, p95 ${quantile(tokens, 0.95)}, total ${tokens.reduce((a, b) => a + b, 0)}`, "");
  lines.push("## By method", table(RATE_HEAD, rateRows(groupBy(calls, c => Object.keys(c.methods ?? { [`(${c.tool})`]: 1 })), 20)), "");
  lines.push("## By app or site", table(RATE_HEAD, rateRows(groupBy(calls, c => c.targets?.length ? c.targets : ["(none)"]), 15)), "");
  const errors = new Map();
  for (const c of calls) if (c.error) errors.set(c.error, (errors.get(c.error) ?? 0) + 1);
  lines.push("## Top errors", table(["count", "error"], [...errors].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([e, n]) => [n, e.replace(/\|/g, "\\|")])), "");
  const parks = count("park"), pointer = count("pointer_on_agent_display"), refusals = count("fill_refused");
  const attach = count("agent_display_attach");
  lines.push("## Events");
  lines.push(`- park ${parks.length} (failed ${parks.filter(e => e.ok === false).length}), p50 ${quantile(parks.map(e => e.ms), 0.5)} ms, p95 ${quantile(parks.map(e => e.ms), 0.95)} ms; unpark ${count("unpark").length}`);
  lines.push(`- agent display attach ${attach.length}, p50 ${quantile(attach.map(e => e.ms), 0.5)} ms; pointer on agent display ${pointer.length}${pointer.length ? ` (last ${pointer.at(-1).ts})` : ""}`);
  lines.push(`- browser bridge down ${count("bridge_down").length}`);
  const reasons = new Map();
  for (const r of refusals) reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + 1);
  lines.push(`- fillCredential refusals ${refusals.length}${reasons.size ? `: ${[...reasons].map(([r, n]) => `${n}× ${r}`).join("; ")}` : ""}`);
  return `${lines.join("\n")}\n`;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("cua-report.mjs")) {
  try {
    const options = parseArgs(process.argv.slice(2));
    process.stdout.write(report(readEntries(options.dir, options.from, options.to), options));
  } catch (error) { console.error(error.message); process.exit(2); }
}
