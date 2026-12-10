import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const APP_ALIASES = {
  "net.whatsapp.whatsapp": "whatsapp",
  "whatsapp": "whatsapp",
  "com.apple.mobilesms": "messages",
  "messages": "messages",
  "com.tinyspeck.slackmacgap": "slack",
  "slack": "slack",
  "com.brave.browser": "brave-browser",
  "brave browser": "brave-browser",
  "brave": "brave-browser",
  "com.google.chrome": "google-chrome",
  "google chrome": "google-chrome",
  "com.apple.notes": "notes",
  "notes": "notes",
  "com.apple.mail": "mail",
  "mail": "mail",
  "com.apple.finder": "finder",
  "finder": "finder",
  "com.apple.safari": "safari",
  "safari": "safari",
  "com.apple.ical": "calendar",
  "calendar": "calendar",
};

export function normalizeAppKey(app) {
  const cleaned = String(app ?? "").trim().toLowerCase().replace(/\.app$/, "");
  if (!cleaned) return "";
  if (Object.hasOwn(APP_ALIASES, cleaned)) return APP_ALIASES[cleaned];
  return cleaned.replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "app";
}

export function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code !== "ESRCH"; }
}

const defaultLockDir = (env = process.env) => env.CUA_APP_LOCK_DIR || path.join(os.tmpdir(), "cua-app-locks");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function readJson(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}

function writeAtomic(file, data) {
  const tmp = `${file}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  renameSync(tmp, file);
}

function safeUnlink(file) {
  try { unlinkSync(file); } catch {}
}

export function createAppLockManager({
  sessionId = `cua-${process.pid}`,
  pid = process.pid,
  lockDir = defaultLockDir(),
  idleYieldMs = Number(process.env.CUA_APP_LOCK_IDLE_MS) || 10_000,
  staleBusyMs = Number(process.env.CUA_APP_LOCK_STALE_MS) || 310_000,
  waitTimeoutMs = Number(process.env.CUA_APP_LOCK_WAIT_MS) || 60_000,
  pollMs = 40,
  heartbeatMs = 2_000,
  now = Date.now,
  isPidAlive = defaultIsPidAlive,
  onWait = () => {},
} = {}) {
  const held = new Set();
  const activeTickets = new Set();
  let busy = false;
  let seq = 0;
  let heartbeat = null;

  const paths = key => {
    const dir = path.join(lockDir, key);
    return { dir, owner: path.join(dir, "owner.json"), queue: path.join(dir, "queue") };
  };

  function ensureDirs(key) {
    const p = paths(key);
    mkdirSync(p.queue, { recursive: true, mode: 0o700 });
    return p;
  }

  function isOwnerStale(owner, hasWaiters) {
    if (!owner || typeof owner !== "object") return true;
    if (!isPidAlive(owner.pid)) return true;
    const t = now();
    if (owner.busy) return t - (owner.heartbeatAt ?? owner.lastActiveAt ?? 0) >= staleBusyMs;
    if (hasWaiters && t - (owner.lastActiveAt ?? 0) >= idleYieldMs) return true;
    return false;
  }

  function updateOwned(key, patch) {
    const p = paths(key);
    const current = readJson(p.owner);
    if (!current || current.sessionId !== sessionId) {
      held.delete(key);
      return false;
    }
    try {
      writeAtomic(p.owner, { ...current, ...patch });
      return true;
    } catch {
      return false;
    }
  }

  function refreshHeartbeats() {
    if (!busy || !held.size) return;
    const t = now();
    for (const key of [...held]) updateOwned(key, { busy: true, heartbeatAt: t, lastActiveAt: t });
  }

  function syncHeartbeatTimer() {
    if (busy && held.size) {
      if (!heartbeat) {
        heartbeat = setInterval(refreshHeartbeats, heartbeatMs);
        heartbeat.unref();
      }
      return;
    }
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  }

  function cleanAndListQueue(queueDir) {
    let entries;
    try { entries = readdirSync(queueDir).filter(f => f.endsWith(".json")).sort(); }
    catch { return []; }
    const live = [];
    const t = now();
    for (const name of entries) {
      const full = path.join(queueDir, name);
      const data = readJson(full);
      if (!data || !isPidAlive(data.pid) || t - (data.createdAt ?? 0) > staleBusyMs) {
        safeUnlink(full);
        continue;
      }
      live.push(name);
    }
    return live;
  }

  function tryClaim(ownerPath, record) {
    try {
      writeFileSync(ownerPath, JSON.stringify(record), { flag: "wx", mode: 0o600 });
      return true;
    } catch (error) {
      if (error?.code === "EEXIST") return false;
      throw error;
    }
  }

  function tryEvictStale(p, expected) {
    const evicted = `${p.owner}.evict.${pid}.${++seq}`;
    try { renameSync(p.owner, evicted); } catch { return false; }
    const actual = readJson(evicted);
    if (actual && actual.sessionId === expected.sessionId && actual.acquiredAt === expected.acquiredAt) {
      safeUnlink(evicted);
      return true;
    }
    try { renameSync(evicted, p.owner); } catch { safeUnlink(evicted); }
    return false;
  }

  async function acquire(app, { timeoutMs } = {}) {
    const key = normalizeAppKey(app);
    if (!key) return { key: "", waitedMs: 0, reacquired: false };
    const p = ensureDirs(key);
    const t0 = now();
    if (held.has(key) && updateOwned(key, { busy: true, lastActiveAt: t0, heartbeatAt: t0 })) {
      syncHeartbeatTimer();
      return { key, waitedMs: 0, reacquired: false };
    }
    const lost = held.delete(key);
    const limit = Math.max(200, Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, waitTimeoutMs) : waitTimeoutMs);
    const deadline = t0 + limit;
    const ticketName = `${String(t0).padStart(16, "0")}-${String(pid).padStart(8, "0")}-${String(++seq).padStart(6, "0")}.json`;
    const ticketPath = path.join(p.queue, ticketName);
    writeFileSync(ticketPath, JSON.stringify({ sessionId, pid, createdAt: t0 }), { mode: 0o600 });
    activeTickets.add(ticketPath);
    let lastHolder = null;
    let waited = false;
    try {
      for (;;) {
        const queue = cleanAndListQueue(p.queue);
        const isFirst = !queue.length || queue[0] === ticketName;
        const current = readJson(p.owner);
        if (!current) {
          if (isFirst) {
            const t = now();
            if (tryClaim(p.owner, { sessionId, pid, acquiredAt: t, lastActiveAt: t, heartbeatAt: t, busy: true })) {
              held.add(key);
              syncHeartbeatTimer();
              const waitedMs = Math.max(0, t - t0);
              if (waited && waitedMs > 0) onWait({ app, key, waitedMs, holder: lastHolder });
              return { key, waitedMs, reacquired: lost };
            }
          }
        } else if (current.sessionId === sessionId) {
          const t = now();
          updateOwned(key, { busy: true, lastActiveAt: t, heartbeatAt: t });
          held.add(key);
          syncHeartbeatTimer();
          return { key, waitedMs: Math.max(0, t - t0), reacquired: lost };
        } else {
          lastHolder = current.sessionId;
          waited = true;
          if (isFirst && isOwnerStale(current, true)) {
            if (tryEvictStale(p, current)) continue;
          }
        }
        const remaining = deadline - now();
        if (remaining <= 0) {
          throw new Error(`Timed out after ${limit} ms waiting for ${app} (in use by ${lastHolder ?? "another agent"}); retry or pass a larger timeout_ms`);
        }
        await sleep(Math.min(pollMs, remaining));
      }
    } finally {
      activeTickets.delete(ticketPath);
      safeUnlink(ticketPath);
    }
  }

  function setBusy(nextBusy) {
    busy = Boolean(nextBusy);
    const t = now();
    for (const key of [...held]) {
      updateOwned(key, { busy, lastActiveAt: t, ...(busy ? { heartbeatAt: t } : {}) });
    }
    syncHeartbeatTimer();
  }

  function release(app) {
    const key = normalizeAppKey(app);
    if (!key) return;
    held.delete(key);
    const p = paths(key);
    const current = readJson(p.owner);
    if (current?.sessionId === sessionId) safeUnlink(p.owner);
    syncHeartbeatTimer();
  }

  function releaseAll() {
    busy = false;
    syncHeartbeatTimer();
    for (const ticket of [...activeTickets]) {
      activeTickets.delete(ticket);
      safeUnlink(ticket);
    }
    for (const key of [...held]) release(key);
  }

  return { acquire, setBusy, release, releaseAll, held };
}
