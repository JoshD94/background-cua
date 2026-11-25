# cua: one background computer-use interface for apps and Brave tabs

`cua-mcp.mjs` is a stdio MCP server that gives an agent one Codex-style JavaScript REPL (`cua`)
over two backends, plus plain `screenshot`, `record`, `cua_status` and `cua_reset` tools:

```
Claude (on the Mac, or on another host over one multiplexed ssh channel)
  └─ cua-mcp.mjs  (persistent; one worker REPL, top-level await, bindings persist)
       ├─ apps → Open Computer Use native MCP (stdio child → LaunchServices app agent with the
       │         Accessibility + Screen Recording grants; visual cursor off, action read-back off)
       │         + window_list / window_capture / window_record (AgentCapture.swift)
       └─ tabs → Open Browser Use host socket (/tmp/open-browser-use/active.json) → Brave extension
```

- One element model: every state read is numbered elements (`<index> <role> <label>`), apps from
  the AX tree, tabs from the extension's quiet DOM snapshot. Actions take those numbers.
- Diffs: re-reading a target returns only changed/added/removed elements plus a renumbering
  note; unchanged reads cost ~10 tokens. Large changes fall back to the full tree.
- Batching: a `cua` call can run any number of actions; at the end the server re-reads every
  target that was acted on and returns its diff, so one round trip covers act + verify.
- Screenshots and recordings use WindowServer per-window capture (covered windows and other
  Spaces work, no activation), with ScreenCaptureKit only as a fallback.
- Tab re-reads after a click wait for the page to settle (tab status, readyState, two equal
  snapshots) and report new page text as `Text +` lines, which element diffs alone miss.
- Helpers on the same model: `cua.open(url, { state, text, shot })`, label targets
  (`tab.click("Save")`, `tab.fill("Email", x)`, `app.click("Send")`; ambiguous labels throw with
  the candidates), `tab.login()` (vault fills through the host, two-step and TOTP pages) and
  `tab.read()` (main content, paged).
- Modules: `cua.use(name)` imports `~/.local/share/cua/modules/<name>.mjs` (saved with
  `cua.saveModule`) or a bundled one from `modules/`; `cua.modules()` lists them.

Install: `scripts/cua/install.sh mac` on the Mac, `scripts/cua/install.sh remote mac` elsewhere,
then `claude mcp add -s user cua -- ~/.local/bin/cua-mcp`. Usage guidance for agents: `skills/cua/SKILL.md`.
Tests: `node --test scripts/cua/tests/*.test.mjs`. Benchmarks: `scripts/cua/bench/compare.sh` (interleaved before/after task bench with Mac load per run;
`BEFORE_MCP`/`AFTER_MCP` pick the servers), `bench/tasks.mjs` (one variant), `bench/run-mac.sh` (native fixture).
