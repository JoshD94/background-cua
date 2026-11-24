import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

function start() {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../cua-mcp.mjs", import.meta.url))], {
    env: { ...process.env, CUA_OCU_COMMAND: process.execPath, CUA_OCU_ARGS: fileURLToPath(new URL("./fake-ocu.mjs", import.meta.url)), OPEN_BROWSER_USE_SOCKET_DIR: "/nonexistent", OBU_SOCKET_DIR: "/nonexistent" },
    stdio: ["pipe", "pipe", "inherit"] });
  const pending = new Map(); let next = 1;
  readline.createInterface({ input: child.stdout }).on("line", l => { const m = JSON.parse(l); pending.get(m.id)?.(m); });
  const rpc = (method, params = {}) => new Promise(r => { const id = next++; pending.set(id, r); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
  const call = async (name, args) => (await rpc("tools/call", { name, arguments: args })).result;
  return { child, rpc, call };
}
const text = r => r.content.filter(c => c.type === "text").map(c => c.text).join("\n");

test("unified server: app state, batching, auto re-read diff, capture, tabs unavailable", async () => {
  const s = start();
  try {
    const init = await s.rpc("initialize", { protocolVersion: "2025-06-18" });
    assert.equal(init.result.serverInfo.name, "cua");
    const tools = (await s.rpc("tools/list")).result.tools.map(t => t.name);
    assert.deepEqual(tools, ["cua", "cua_reset", "screenshot", "record", "cua_status"]);

    let r = await s.call("cua", { code: 'var app = await cua.getApp("Fake")' });
    assert.match(text(r), /## cua API/);
    assert.match(text(r), /2 row \(selected\) Item 2/);

    r = await s.call("cua", { code: "await app.click(7)" });
    assert.equal(r.isError, false);
    assert.match(text(r), /diff since last read: 2 changed/);
    assert.match(text(r), /~ \t7 row \(selected\) Item 7/);
    assert.doesNotMatch(text(r), /Item 20/);

    r = await s.call("cua", { code: "await app.getAXState()" });
    assert.match(text(r), /no change since last read/);

    r = await s.call("cua", { code: "1 + 1" });
    assert.equal(text(r), "2");

    r = await s.call("screenshot", { app: "Fake" });
    assert.equal(r.content[0].type, "image");

    r = await s.call("record", { action: "start", app: "Fake", max_seconds: 5 });
    assert.match(text(r), /r1/);
    r = await s.call("record", { action: "stop", id: "r1" });
    assert.match(text(r), /seconds/);

    r = await s.call("cua", { code: 'await cua.getTab("x")' });
    assert.equal(r.isError, true);
    assert.match(text(r), /Browser bridge is not running/);

    r = await s.call("cua", { code: "await cua.getState()" });
    assert.match(text(r), /Fake — com.example.fake/);
    assert.match(text(r), /tabs: Browser bridge is not running/);
  } finally { s.child.stdin.end(); s.child.kill(); }
});
