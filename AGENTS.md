# background-cua

Private fork of Open Computer Use that powers `cua`, Joshua's background computer-use MCP server for his Mac.
Agents (Claude on the Mac, or on Yoga over ssh) drive native apps and Brave tabs without taking focus,
raising windows, moving the pointer or switching his tabs. Only Joshua's agents use it; there are no
releases, packages or upstream PRs. Keep the GitHub repo private.

## Layout

- `scripts/cua/`: the MCP server (Node, no dependencies).
  - `cua-mcp.mjs`: stdio MCP protocol, the three tools (`cua`, `cua_status`, `cua_reset`), shutdown.
  - `repl.mjs` + `cua-kernel.mjs`: one worker thread running a persistent REPL, started on the first call;
    a timeout terminates and restarts it.
  - `api.mjs`: the `cua` object (diffs, docs on first use, capture, vault, modules); `app.mjs` (accessibility
    apps), `tab.mjs` (Brave tabs, login, read, settle), `elements.mjs` (labels, login fields, text diffs),
    `tree-diff.mjs`, `util.mjs`, `cua-docs.mjs` (every token the model sees at session start).
  - `backends.mjs`: Open Computer Use child (`OpenComputerUse mcp`), Open Browser Use host socket, agent-secrets.
  - `host-ops.mjs`: credential fills with guards and tab recording, on the host side of the REPL.
  - `modules/`: bundled `cua.use()` recipes. `bench/`: task bench and footprint. `tests/`: node tests.
- `apps/OpenComputerUse` + `packages/OpenComputerUseKit`: the signed native app (accessibility tree, actions,
  focus guard, window capture and recording, agent display parking). `packages/OpenComputerUseVirtualDisplayShim`
  backs `windowPlacement: "agent_display"`.
- `packages/agent-secrets`: the Bitwarden broker used by `login`/`fillCredential` (installed to
  `~/.local/share/agent-secrets` on the Mac).
- `skills/cua/SKILL.md`: copy of the agent skill; the live one is `~/.config/agent-setup/skills/cua/SKILL.md`
  (identical on Yoga and the Mac).
- `scripts/dev/`: `build-signed.sh`, `install-local.sh`, `focus-watch.swift`, `focus-gate.sh` (regression gate).

## Verify

- `scripts/ci.sh`: lint (`scripts/cua/lint.mjs`: syntax, no comments, unused imports, whitespace; `bash -n`),
  node tests, agent-secrets tests. Runs anywhere with Node 22+ and Python 3; takes seconds.
- Swift: `scripts/dev/build-signed.sh` on the Mac through the job queue only
  (`job submit --kind script --needs mac --no-sync --cwd <mac checkout> --cmd ./scripts/dev/build-signed.sh`).
  `swift test` covers the pure-logic Kit tests.
- Accuracy: `scripts/cua/bench/compare.sh` on the Mac (`BEFORE_MCP`/`AFTER_MCP` wrappers, interleaved rounds,
  Mac load per run). `node scripts/cua/bench/footprint.mjs` for startup, memory and fixed tokens.
- Run `.build/dev/focus-watch` during any live test and report it.

## Install

- JS server: `scripts/cua/install.sh mac` on the Mac; `scripts/cua/install.sh remote mac` on Yoga.
  Registered with `claude mcp add -s user cua -- ~/.local/bin/cua-mcp`.
- App: `scripts/dev/install-local.sh` replaces `/Applications/Open Computer Use.app` (backup in
  `~/Library/Caches/open-computer-use/app-backup`) and runs `doctor --json`.
- Brave extension and native host: the `background-cua-browser` repo.

## Landmines

- Signing: identity "Agent Hands Local Signing" in `~/.config/agent-hands-signing`, bundle id
  `com.ifuryst.opencomputeruse`. Changing either drops the Accessibility and Screen Recording grants.
- The live `cua-mcp` processes keep old code until their Claude session restarts.
- Screen captures use WindowServer per-window capture so the ScreenCaptureKit consent alert never appears;
  do not switch capture to ScreenCaptureKit.
- Mac hard rules (global.md): never take focus, act only in agent tabs and own windows, `cua.finalize()` after use,
  no visible launches while the user is active (`cua_status` idle < 600 s).
- Code has no comments; lint enforces it for the JS.
