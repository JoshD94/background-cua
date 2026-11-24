// Worker that hosts the persistent REPL for the unified cua server. Same broker protocol as
// scripts/node-repl/open-computer-use-kernel.mjs, but with the unified `cua` API.
import { parentPort } from "node:worker_threads";
import { PersistentJavaScriptSession } from "../node-repl/open-computer-use-repl.mjs";
import { createCua } from "./cua-api.mjs";
import { API_DOCS } from "./cua-docs.mjs";

let nextNativeId = 1;
let activeTimeoutMs;
const pendingNative = new Map();
const native = {
  request(method, params, timeoutMs = activeTimeoutMs) {
    const id = nextNativeId++;
    return new Promise((resolve, reject) => {
      pendingNative.set(id, { resolve, reject });
      parentPort.postMessage({ type: "native_request", id, method, params, timeoutMs });
    });
  },
};
const session = new PersistentJavaScriptSession({
  native,
  createApi: (broker, output) => createCua({ rpc: (method, params, timeoutMs) => broker.request(method, params, timeoutMs), output, documentation: API_DOCS }),
  afterEval: "await cua.__flushDirty()",
  showResult: true,
});

parentPort.on("message", async message => {
  if (message.type === "native_response") {
    const pending = pendingNative.get(message.id);
    if (!pending) return;
    pendingNative.delete(message.id);
    if (message.error) pending.reject(new Error(message.error));
    else pending.resolve(message.result);
    return;
  }
  if (message.type === "exec") {
    let result;
    try {
      activeTimeoutMs = message.timeoutMs;
      result = await session.run(message.code, 0, message.requestMeta);
    } catch (error) {
      result = { content: [{ type: "text", text: `Error: ${error instanceof Error ? error.message : String(error)}` }], isError: true };
    }
    activeTimeoutMs = undefined;
    parentPort.postMessage({ type: "result", id: message.id, result });
  }
});
