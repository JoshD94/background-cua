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

## Call log and report

- Every tool call appends one JSONL line to `~/Library/Logs/cua/cua-YYYY-MM-DD.jsonl` on the Mac (`calllog.mjs`,
  lines are buffered and appended once a second off the call path, ~0.1 ms per call; `CUA_LOG_DIR=off` disables, files older than 30 days are deleted).
  Fields: `ts`, `session`, `client` (`mac`, or `yoga` when the Yoga ssh wrapper started it), `tool`, `ms`, `outcome` (`ok`/`error`/`timeout`/`refused`),
  `tokens` (output estimate), `error` (first line, quoted text and URL paths removed), `methods` (backend calls and
  counts, e.g. `obu:quietAction.click`), `targets` (`app:<name>` or tab origin), `events` (`park`/`unpark` with
  ms, `fill_refused` with reason, `bridge_down`).
- The app agent appends its own lines (`"src":"ocu"`): `agent_display_attach` (ms, bounds, whether it touches a
  user display), `agent_display_detach` (reason, lifetime), `park`/`unpark` (ms) and `pointer_on_agent_display`.
- Never logged: code, typed or filled values, secrets, page text, tab titles, full URLs, screenshots.
- `cua-report [--days N | FROM [TO]]` prints a short markdown summary (counts, error/timeout/refusal rates and
  p50/p95 by method and by app or site, top errors, events). On Yoga, `cua-report` first copies the Mac logs to
  `~/.local/state/cua/logs` (kept 30 days) and reports from that copy.
