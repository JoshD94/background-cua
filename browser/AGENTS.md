# browser (Brave extension & native host)

Fork of Open Browser Use consolidated into `background-cua/browser/`: the Brave extension and native messaging host behind the tab half of `cua`. Only Joshua's agents use it; no store releases, packages or upstream PRs.

## Layout

- `apps/chrome-extension/`: MV3 extension. `background.js` speaks JSON-RPC to the native host and serves the
  methods cua calls: getInfo, getTabs, getUserTabs, createTab, navigate, tabStatus, quietAction (snapshot, read,
  fill, click, select, check through `chrome.scripting`, no debugger bar), claimUserTab, finalizeTabs, attach,
  detach, executeCdp, cdpBatch (trusted input), fetchResource (cookie fetch, no download), turnEnded, reloadExtension.
  Agent tabs live in one shared collapsed "ADE" group per window (deliverables stay in "ADE" expanded); a claimed user tab is tracked in `claimedTabs`, never regrouped. Client disconnects close non-deliverable agent tabs via `sessionDisconnected`, and heartbeat sweeps orphaned tabs.
- `cmd/open-browser-use/`: the native host binary: Brave launches it with the extension origin; `host` runs the
  same relay by hand; `install-manifest` writes the Brave and Chrome NativeMessagingHosts manifests (Brave on
  macOS reads Chrome's folder).
- `internal/host`: socket relay (`/tmp/open-browser-use/*.sock`, `active.json`); `internal/wire`: framing.
- `scripts/joshd/`: `stage-mac.sh` (build host for darwin/arm64, rsync the keyed extension, register the host),
  `install-mac.sh` (stage + brave-agent + "Brave Agent.app" + login item), `brave-agent` (relaunches Brave with
  `--load-extension` and `--silent-debugger-extension-api`).

## Verify

`scripts/verify` (Yoga; needs Git and `uvx`): comment check, shellcheck (`scripts/verify` and `scripts/joshd/*.sh`),
gofmt, go vet, go test, `node --check`, `bash -n`, whitespace, extension tests. Go lives at `~/.local/go-toolchain/go/bin`.

## Install (from Yoga)

- Extension only: rsync `apps/chrome-extension/` to the Mac's `~/Library/Application Support/OpenBrowserUse/extension/`
  (excluding tests) and set the manifest `key` (see `stage-mac.sh`). Only call `reloadExtension` over the host
  socket if Brave's `Secure Preferences` has `extensions.ui.developer_mode === true` AND no other agent sessions
  hold open tabs (`reloadExtension` refuses active sessions unless `force: true`). If Developer mode is off,
  leave the staged files for the next Brave launch — calling `chrome.runtime.reload()` while Developer mode is
  off makes Brave disable the `--load-extension` extension (`DISABLE_UNSUPPORTED_DEVELOPER_EXTENSION`).
  Never reload through the Brave UI.
- Host and extension: `scripts/joshd/stage-mac.sh`.

## Landmines

- The manifest `key` pins the extension id `pnbmoicbkopffjjgfgfglopechaiemkp`; without it the native host refuses it.
- Never call `reloadExtension` when Brave's `Developer mode` is off: Chromium disables `--load-extension` on
  `chrome.runtime.reload()` (`disable_reasons: [16777216]`), killing the bridge until Brave restarts or Developer
  mode is enabled.
- Brave must run with `--silent-debugger-extension-api` (brave-agent), or CDP calls show the debugging bar.
- Agents may work in-place on any existing user tab outside ADE via `claimUserTab` (never move it into ADE,
  never steal focus, never close it unless the user explicitly asks via `allowUserTabs: true`).
- `downloads.onDeterminingFilename` cancels and erases downloads started by agent tabs before Brave can show a save
  sheet on the user's window; `navigate`/`createTab` report them as `download` and cua fetches the file instead.
  For big or login-gated files cua arms `Fetch` interception (Document responses) on the tab and streams the body with
  `Fetch.takeResponseBodyAsStream` + `IO.read`, so the browser never starts a download and nothing changes here.
  A body that breaks off is resumed by re-navigating the tab with a `Range` header added at the Fetch Request stage.
- No comments in code. A rare weird decision may stay as a comment that starts with `Why:` (agent groups stay
  collapsed; tabs are detached at turn end). Comment checking uses the root repo's `scripts/comment-check/`.
- The relay never blocks on one client: each has an outbound queue and one writer. A full queue drops
  notifications; a response waits at most `responseQueueTimeout`, then that client is closed. A blocking write
  froze every agent when one client stopped reading screencast frames.
