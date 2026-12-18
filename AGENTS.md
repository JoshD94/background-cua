# background-cua

Private fork of Open Computer Use that powers `cua`, Joshua's background computer-use MCP server for his Mac.
Agents (Claude on the Mac, or on Yoga over ssh) drive native apps and Brave tabs without taking focus,
raising windows, moving the pointer or switching his tabs. Only Joshua's agents use it; there are no
releases, packages or upstream PRs. Keep the GitHub repo private.

## Layout

- `scripts/cua/`: the MCP server (Node, no dependencies).
- `scripts/skydive/`: Background Skydive — TypeSafe-Jev-style System-1 voice & component-grounded GUI engine running silently in the background via `cua` (zero focus steal), powered by Joshua's Personal Claude (`claude-haiku` / `claude-sonnet` persistent `stream-json`, `$0` API cost) or Antigravity (`agy-hydrogen` / `agy-neon`) subscriptions, with ElevenLabs/Deepgram/Apple Speech voice pipeline, code-level safety gates, dry-run mode, visual `annotate`, and `skydive bench`.
  - `cua-mcp.mjs`: stdio MCP protocol, the three tools (`cua`, `cua_status`, `cua_reset`), shutdown.
  - `repl.mjs` + `cua-kernel.mjs`: one worker thread running a persistent REPL, started on the first call;
    a timeout terminates and restarts it.
  - `api.mjs`: the `cua` object (diffs, docs on first use, capture, vault, modules); `app.mjs` (accessibility
    apps), `tab.mjs` (Brave tabs, login, read, settle), `elements.mjs` (labels, login fields, text diffs), `keys.mjs` (key specs → CDP key events for `tab.press`/`tab.type`),
    `tree-diff.mjs`, `util.mjs`, `cua-docs.mjs` (every token the model sees at session start).
  - `backends.mjs`: Open Computer Use child (`OpenComputerUse mcp`), Open Browser Use host socket, agent-secrets.
  - `calllog.mjs` + `cua-report.mjs`: one JSONL line per call (method that threw, time per method, error source from
    `errors.mjs`); `janitor.mjs` closes agent tabs unused for 5 min; `app-lock.mjs` serializes concurrent native app sessions with a cross-process per-app FIFO lock.
  - `remote-relay.mjs`: Yoga's `cua-mcp` (stdio over ssh); a dropped link is reopened on the next call instead of
    leaving the MCP server disconnected for the rest of the Claude session. A TCP probe of the Mac's ssh port fails a
    sleeping Mac in 2.5 s with a `yoga-browser` hint.
  - `sensitive.mjs`: masks secret-looking field values in every state, query, read and tool result (one shield per server,
    applied in `createRouter` and on the final result). New output paths must go through it.
  - `recipes.mjs`: per-site labels that worked (`cua.recipe`), stored on the Mac in `~/.local/share/cua/recipes.json`.
  - `host-ops.mjs`: credential fills with guards and tab recording, on the host side of the REPL.
  - `modules/`: bundled `cua.use()` recipes. `bench/`: task bench and footprint. `tests/`: node tests.
- `apps/OpenComputerUse` + `packages/OpenComputerUseKit`: the signed native app (accessibility tree, actions,
  focus guard, window capture and recording, agent display parking). `packages/OpenComputerUseVirtualDisplayShim`
  backs `windowPlacement: "agent_display"`.
- `packages/agent-secrets`: the Bitwarden broker used by `login`/`fillCredential` (installed to
  `~/.local/share/agent-secrets` on the Mac).
- `browser/`: the Brave MV3 extension (`apps/chrome-extension/`), Go native messaging host (`cmd/open-browser-use/`,
  `internal/`), and Mac staging scripts (`scripts/joshd/stage-mac.sh`, `install-mac.sh`, `brave-agent`), consolidated
  from the former `background-cua-browser` repo. See `browser/AGENTS.md` for details.
- `skills/cua/SKILL.md`: copy of the agent skill; the live one is `~/.config/agent-setup/skills/cua/SKILL.md`
  (identical on Yoga and the Mac).
- `scripts/dev/`: `build-signed.sh`, `install-local.sh`, `focus-watch.swift`, `focus-gate.sh` (regression gate).

## Verify

- `scripts/ci.sh`: `scripts/lint` (comment check, ruff, shellcheck, SwiftLint `--strict`; pinned tools, downloaded on first
  use), `scripts/cua/lint.mjs` (syntax, unused imports, whitespace, `bash -n`), node tests (cua, skydive, browser extension),
  Go vet/test in `browser/` (when Go is installed), and agent-secrets tests.
  Runs anywhere with Node 22+ and Python 3; takes seconds. `browser/scripts/verify` runs the browser-only subset.
- Swift: `scripts/dev/build-signed.sh` on the Mac through the job queue only
  (`job submit --kind script --needs mac --no-sync --cwd <mac checkout> --cmd ./scripts/dev/build-signed.sh`).
  `swift test` covers the pure-logic Kit tests.
- Accuracy: `scripts/cua/bench/compare.sh` on the Mac (`BEFORE_MCP`/`AFTER_MCP` wrappers, interleaved rounds,
  Mac load per run). `node scripts/cua/bench/footprint.mjs` for startup, memory and fixed tokens.
- Run `.build/dev/focus-watch` during any live test and report it.
- Launch, reopen and quit tests never use the user's apps while he is active: build the throwaway apps with
  `scripts/cua/tests/launch-fixture/build.sh ~/Applications/cua-launch-fixtures` (quiet, activates, nowindow,
  reopenactivates; found by name), delete the folder and fixture entries in
  `~/Library/Caches/open-computer-use/self-activating.json` afterwards. A dist build's `mcp` can start its own app-agent
  on the shared socket; stop only that one when done.

## Install

- JS server: `scripts/cua/install.sh mac` on the Mac; `scripts/cua/install.sh remote mac` on Yoga.
  Registered with `claude mcp add -s user cua -- ~/.local/bin/cua-mcp`.
- App: `scripts/dev/install-local.sh` replaces `/Applications/Open Computer Use.app` (backup in
  `~/Library/Caches/open-computer-use/app-backup`) and runs `doctor --json`.
- Brave extension and native host: `browser/scripts/joshd/stage-mac.sh` (from Yoga).

## Landmines

- Signing: identity "Agent Hands Local Signing" in `~/.config/agent-hands-signing`, bundle id
  `com.ifuryst.opencomputeruse`. Changing either drops the Accessibility and Screen Recording grants.
- The live `cua-mcp` processes keep old code until their Claude session restarts.
- Screen captures use WindowServer per-window capture so the ScreenCaptureKit consent alert never appears;
  do not switch capture to ScreenCaptureKit.
- Mac hard rules (global.md): never take focus, act only in agent tabs and own windows, `cua.finalize()` after use,
  no visible launches while the user is active (`cua_status` idle < 600 s). The hidden, non-activating launch in
  `AppLauncher` is allowed any time; `release_apps` (finalize and session end) quits what it opened.
- No comments in code. A rare weird business decision may stay as a comment that starts with `Why:`.
  `scripts/comment-check/` is a vendored copy of `~/.config/agent-setup/tools/comment-check`; update it with that
  folder's `install` script. It does not read Objective-C or HTML.

## Traps in the native code

- A password field's value is never read or read back: AppKit answers an empty string, which once made `type_text`
  replace the whole password, and an app that answers in clear would leak it into snapshots and logs.
- An AX error does not always mean nothing happened. For a click action, `cannotComplete`, `failure`,
  `attributeUnsupported` or `noValue` can come after the app already acted (`clickActionRan` throws, and counts
  `attributeUnsupported` from `AXOpen` as done). For attribute writes only the refusals listed in
  `clickAttributeWasSet` and `accessibilityWriteProvesNothingApplied` prove nothing applied. Never retry or resend
  input through another path unless the code proves it was refused. `AXPress` on a disabled `NSButton` reports
  success and does nothing.
- Some apps (WhatsApp, Messages) list no AX windows while theirs sit on another Space; `RemoteWindows` finds them
  by remote token. A reopen event to an app with a minimized window makes it activate itself, so minimized windows are
  read as they are.
- An occlusion pin (`WindowOcclusionKeepAlive`) freezes the app's own idea of whether its window is visible, for every
  later change, until released, and a release does not tell the app the current state. Pin only windows WindowServer
  reports on screen: a window pinned while on another Space or hidden stays "hidden" to Chromium after the user brings it
  back, so it stops drawing (T3 Code looked frozen until force quit).
- Binding a target: AX windows leave sheets out (a sheet is the focused window); AX geometry can be NaN or infinite
  and `Int(Double)` traps on it.
- Threads without a run loop (stdio reader, app-agent connection) need an `autoreleasepool` per request, or every
  screenshot stays in memory for the session.
- `DateComparison.swift` exists because debug builds on Xcode 26.6 crash in `Date`'s `Comparable` witness; keep using it.
- Private SkyLight ABI lives in `SkyLightSPI.swift` and `FocusGuard.swift`; its recipes come from Cua Driver and
  yabai (`THIRD_PARTY_NOTICES.md`). In `TimingLog.swift`, the focus-settle and click-scale defaults were benchmarked
  on macOS 27 (click scale 0 fails every click), so re-measure before lowering them; the typing and key-press gaps
  are older compatibility defaults.
