import assert from "node:assert/strict";
import test from "node:test";
import { pilotToolDeclarations, runPilot } from "../pilot.mjs";

function makeFakeWebSocket(script) {
  return class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.sent = [];
      queueMicrotask(() => {
        this.onopen?.();
      });
    }
    send(payload) {
      const msg = JSON.parse(payload);
      this.sent.push(msg);
      if (msg.setup) {
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ setupComplete: {} }) }));
        return;
      }
      const next = script.shift();
      if (next) {
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(next) }));
      }
    }
    close() {}
  };
}

test("pilotToolDeclarations exposes complete visual action set", () => {
  const decls = pilotToolDeclarations()[0].functionDeclarations.map(d => d.name);
  for (const name of ["click", "hover", "drag", "scroll", "type_text", "press_key", "wait", "done", "stuck"]) {
    assert.ok(decls.includes(name), `missing ${name}`);
  }
});

test("runPilot chains multi-step actions and sends fresh screenshots in toolResponse", async () => {
  const executed = [];
  let frame = 0;
  const capture = async () => ({
    base64: Buffer.from(`frame-${++frame}`).toString("base64"),
    bytes: Buffer.from(`frame-${frame}`),
    mimeType: "image/jpeg",
    width: 768,
    height: 480,
  });
  const execute = async (action, args) => {
    executed.push([action, args]);
    return "ok";
  };

  const WS = makeFakeWebSocket([
    {
      toolCall: {
        functionCalls: [
          { id: "c1", name: "click", args: { x: 200, y: 150 } },
          { id: "c2", name: "type_text", args: { text: "Hello" } },
        ],
      },
    },
    {
      toolCall: {
        functionCalls: [{ id: "c3", name: "press_key", args: { key: "Return" } }],
      },
    },
    {
      toolCall: {
        functionCalls: [{ id: "c4", name: "done", args: { summary: "Submitted Hello" } }],
      },
    },
  ]);

  const result = await runPilot({
    goal: "Type Hello and submit",
    capture,
    execute,
    options: { apiKey: "test-key", settleMs: 0 },
    WebSocketImpl: WS,
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, "done");
  assert.equal(result.summary, "Submitted Hello");
  assert.equal(result.steps, 3);
  assert.deepEqual(executed, [
    ["click", { x: 200, y: 150 }],
    ["type_text", { text: "Hello" }],
    ["press_key", { key: "Return" }],
  ]);
  assert.equal(frame, 3);
});

test("runPilot stops cleanly on stuck and enforces maxSteps", async () => {
  const capture = async () => ({ base64: "AA==", bytes: Buffer.from([0]), mimeType: "image/jpeg", width: 100, height: 100 });
  const execute = async () => "ok";

  const stuckResult = await runPilot({
    goal: "Pay invoice",
    capture,
    execute,
    options: { apiKey: "test-key", settleMs: 0 },
    WebSocketImpl: makeFakeWebSocket([
      { toolCall: { functionCalls: [{ id: "s1", name: "stuck", args: { reason: "Needs payment confirmation" } }] } },
    ]),
  });
  assert.equal(stuckResult.ok, false);
  assert.equal(stuckResult.status, "stuck");
  assert.match(stuckResult.summary, /payment confirmation/i);

  const cappedResult = await runPilot({
    goal: "Loop forever",
    capture,
    execute,
    options: { apiKey: "test-key", settleMs: 0, maxSteps: 2 },
    WebSocketImpl: makeFakeWebSocket([
      { toolCall: { functionCalls: [{ id: "l1", name: "click", args: { x: 10, y: 10 } }] } },
      { toolCall: { functionCalls: [{ id: "l2", name: "click", args: { x: 20, y: 20 } }] } },
      { toolCall: { functionCalls: [{ id: "l3", name: "done", args: { summary: "too late" } }] } },
    ]),
  });
  assert.equal(cappedResult.ok, false);
  assert.equal(cappedResult.status, "max_steps");
  assert.equal(cappedResult.steps, 2);
});

test("runPilot serializes streamed back-to-back toolCall messages strictly in order", async () => {
  const events = [];
  const capture = async () => ({ base64: "AA==", bytes: Buffer.from([0]), mimeType: "image/jpeg", width: 100, height: 100 });
  const execute = async action => {
    events.push(`start:${action}`);
    await new Promise(r => setTimeout(r, 25));
    events.push(`end:${action}`);
    return "ok";
  };

  class StreamedWS {
    constructor() {
      this.sent = [];
      queueMicrotask(() => this.onopen?.());
    }
    send(payload) {
      const msg = JSON.parse(payload);
      this.sent.push(msg);
      if (msg.setup) {
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ setupComplete: {} }) }));
      } else if (msg.clientContent) {
        queueMicrotask(() => {
          this.onmessage?.({ data: JSON.stringify({ toolCall: { functionCalls: [{ id: "1", name: "click", args: { x: 1, y: 2 } }] } }) });
          this.onmessage?.({ data: JSON.stringify({ toolCall: { functionCalls: [{ id: "2", name: "type_text", args: { text: "hi" } }] } }) });
        });
      } else if (msg.toolResponse?.functionResponses?.[0]?.id === "2") {
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ toolCall: { functionCalls: [{ id: "3", name: "done", args: { summary: "ok" } }] } }) }));
      }
    }
    close() {}
  }

  const res = await runPilot({ goal: "Click then type", capture, execute, options: { apiKey: "k", settleMs: 0 }, WebSocketImpl: StreamedWS });
  assert.equal(res.ok, true);
  assert.deepEqual(events, ["start:click", "end:click", "start:type_text", "end:type_text"]);
  assert.deepEqual(res.trace.slice(0, 2).map(t => t.step), [1, 2]);
});
