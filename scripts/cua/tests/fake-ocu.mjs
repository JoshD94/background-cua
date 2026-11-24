// Minimal stand-in for the Open Computer Use MCP: a list of rows; clicking row N selects it.
import readline from "node:readline";
let selected = 2;
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const tree = () => ["App=com.example.fake (pid 1)", 'Window: "Fake", App: Fake.', "0 standard window Fake",
  "\t31 text field Name", "\t32 checkbox I agree", ...Array.from({ length: 30 }, (_, i) => `\t${i + 1} row${i + 1 === selected ? " (selected)" : ""} Item ${i + 1}`)].join("\n");
const tools = ["list_apps", "get_app_state", "click", "set_value", "type_text", "press_key", "query", "window_capture", "window_list", "window_record"];
const send = m => process.stdout.write(JSON.stringify(m) + "\n");
readline.createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize") return send({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake" } } });
  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: tools.map(name => ({ name, inputSchema: {} })) } });
  const { name, arguments: a } = params;
  const text = t => send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: t }] } });
  if (name === "list_apps") return text("Fake — com.example.fake [running]");
  if (name === "get_app_state") return text(tree());
  if (name === "click") { selected = Number(a.element_index); return text("clicked"); }
  if (name === "window_capture") return send({ jsonrpc: "2.0", id, result: { content: [{ type: "image", data: png, mimeType: "image/png" }, { type: "text", text: `window 42 captured` }] } });
  if (name === "window_record") return text(JSON.stringify(a.action === "start" ? { id: "r1", path: "/tmp/r1.mp4" } : a.action === "list" ? [] : { id: a.id, path: "/tmp/r1.mp4", seconds: 1, bytes: 10 }));
  if (name === "query") return text(JSON.stringify({ matches: [{ element_index: "7", role: "row", title: "Item 7" }], truncated: false, stop_reason: "complete" }));
  return text("ok");
});
