# cua MCP server

`cua-mcp.mjs` is a dependency-free stdio MCP server with three tools: `cua` (JavaScript with the `cua` API,
top-level await, bindings persist), `cua_status` and `cua_reset`.

```
Claude ── stdio (or ssh from Yoga) ── cua-mcp.mjs
            └─ worker REPL (started on the first call) ── cua API
                 ├─ apps → OpenComputerUse mcp → signed app agent (accessibility, capture)
                 ├─ tabs → Open Browser Use host socket → Brave extension
                 └─ vault → agent-secrets engine (fills happen host-side; secrets never reach the REPL)
```

- Every state read is numbered elements; re-reads are diffs; targets acted on are re-read at the end of a call.
- Label targets (`tab.click("Save")`, `app.click("Send")`) throw with the candidates when ambiguous.
- `cua.open`, `tab.login`, `tab.read`, `cua.use(module)` are the high-level helpers.

Tests: `node --test tests/*.test.mjs`. Lint: `node lint.mjs`. Bench: `bench/compare.sh`, `bench/footprint.mjs`.
