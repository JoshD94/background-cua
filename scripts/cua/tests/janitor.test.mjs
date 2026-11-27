import test from "node:test";
import assert from "node:assert/strict";
import { createTabJanitor } from "../janitor.mjs";

function setup() {
  let clock = 0, busy = false, closedCount = 0;
  const finalized = [];
  const own = [1, 2, 3, 4], active = new Set();
  const request = async (method, params) => {
    if (method === "obu:getTabs") return own.map(id => ({ id }));
    if (method === "obu:getUserTabs") return own.map(id => ({ id, active: active.has(id) }));
    if (method === "obu:finalizeTabs") { finalized.push(params.keep); return {}; }
    throw new Error(method);
  };
  const janitor = createTabJanitor({ request, idleMs: 1000, now: () => clock, busy: () => busy, onClose: n => { closedCount += n; } });
  return { janitor, finalized, active, tick: ms => { clock += ms; }, setBusy: v => { busy = v; }, closed: () => closedCount };
}

test("agent tabs unused for the idle limit close; handed-off, viewed, claimed and busy cases stay", async () => {
  const { janitor, finalized, active, tick, setBusy, closed } = setup();
  for (const id of [1, 2, 3]) janitor.observe("obu:createTab", { url: "x" }, { id });
  janitor.observe("obu:finalizeTabs", { keep: [{ tabId: 3, status: "handoff" }] }, {});
  for (const id of [1, 2]) janitor.observe("obu:createTab", {}, { id });
  tick(600);
  janitor.observe("obu:quietAction", { tabId: 2, action: "read" }, {});
  tick(500);
  active.add(4);
  setBusy(true);
  assert.equal(await janitor.sweep(), 0);
  setBusy(false);
  assert.equal(await janitor.sweep(), 1);
  assert.deepEqual(finalized, [[{ tabId: 2, status: "handoff" }, { tabId: 3, status: "handoff" }, { tabId: 4, status: "handoff" }]]);
  assert.equal(closed(), 1);
  assert.match(janitor.explain("obu:quietAction", { tabId: 1 }, new Error("Tab 1 is not part of browser session cua-1")).message, /Tab 1 was closed after 0 min unused/);
  assert.equal(janitor.explain("obu:quietAction", { tabId: 2 }, new Error("boom")).message, "boom");
  active.add(2);
  tick(2000);
  assert.equal(await janitor.sweep(), 0);
  assert.ok(janitor.spawned.has(2));
});
