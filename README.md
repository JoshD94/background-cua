# open-computer-use, background fork

An agent drives the user's Mac apps and Brave tabs **while the user keeps working on the same Mac**:
it never takes focus, raises a window, moves the pointer or switches a tab. One MCP server, `cua`,
covers native apps, browser tabs, credentials, screenshots and recordings.

This is a fork of [iFurySt/open-computer-use](https://github.com/iFurySt/open-computer-use). It adds a
background-only policy to the macOS service, a unified JavaScript MCP (`cua`) over this service and
[open-browser-use](https://github.com/iFurySt/open-browser-use) (Brave tabs through an extension), and
`agent-secrets`, which fills logins from a Bitwarden vault without showing secrets to the model.
The upstream README follows below.

## How it differs from upstream

| | upstream | this fork |
|---|---|---|
| Focus | may activate, raise or launch apps; software cursor overlay | never, unless the host opts in; a focus guard reverts self-activation and reports it |
| Windows | acts on the key window | `window_id` / `window_title` on every call; never falls back to the user's window; covered or other-Space windows render on an invisible agent display |
| Text | `type_text` types into the focused element | `type_text(element_index)` inserts into that element (web textareas, contenteditable, background windows) and reads it back |
| Browser | separate project | Brave tabs in collapsed agent groups through the same `cua` API: background tabs, several agents at once, no debugger banner |
| Credentials | none | `fillCredential` from Bitwarden with URI and masked-field guards; the secret never enters model context |
| Capture | screenshot with state | per-window hardware capture and H.264 recording of covered windows and background tabs |
| Safety | | refuses input during secure input and system auth prompts; blocklist for password managers, Keychain, terminals, System Settings |

## Install (macOS 14+, Apple silicon)

1. Build and install the app (signed with your own identity so permission grants survive rebuilds),
   or use the upstream release for native apps only:
   `OPEN_COMPUTER_USE_CODESIGN_MODE=identity OPEN_COMPUTER_USE_CODESIGN_IDENTITY="<your identity>" ./scripts/build-open-computer-use-app.sh release`,
   then copy `dist/Open Computer Use.app` to `/Applications`.
2. Grant **Accessibility** and **Screen Recording** to Open Computer Use once
   (`"/Applications/Open Computer Use.app/Contents/MacOS/OpenComputerUse" doctor` opens onboarding only if something is missing).
3. Install the `cua` server: `scripts/cua/install.sh mac`, then
   `claude mcp add -s user cua -- ~/.local/bin/cua-mcp`. From another host:
   `scripts/cua/install.sh remote <ssh-host>` and the same `claude mcp add` there (one multiplexed ssh channel).
4. Agent guidance: [skills/cua/SKILL.md](skills/cua/SKILL.md).
5. Optional virtual display for covered windows: `"virtualDisplay": { "enabled": true }` in
   `~/.config/ocu/config.json` ([configuration](docs/configuration.md#background-only-policy-fork)).

### Brave tabs

Uses the [open-browser-use fork](https://github.com/JoshD94/open-browser-use/tree/joshd/brave):

1. Build the native host (`go build ./cmd/open-browser-use`) and register it:
   `open-browser-use install-manifest --browser brave --extension-id <id> --path <host binary>`.
   Brave 1.100 reads user-level native hosts from Google Chrome's folder; the command writes both.
2. Start Brave with `--load-extension=<unpacked extension dir> --silent-debugger-extension-api`.
   The second switch removes the "started debugging this browser" bar; any extension with the
   `debugger` permission gains the same, so keep extensions to trusted ones.
3. Agent tabs open as inactive tabs in a collapsed group of the focused window. Hidden tabs that Brave
   freezes are woken through the debugger before a quiet action runs.

### Credentials

`packages/agent-secrets` ([README](packages/agent-secrets/README.md)) wraps the Bitwarden CLI with its own
data directory. `packages/agent-secrets/scripts/install.sh` installs it and a LaunchAgent that locks the vault
after 30 idle minutes. `cua` starts `agent-secrets engine` on first use.

## Security model

- **Background only.** No activation, raise, launch or cursor overlay by default. Input is refused while
  secure input or a system authentication or consent prompt is up. Blocklisted apps (password managers,
  Keychain, terminals, System Settings, prompt agents) are refused; `apps.blocked` / `apps.allowed` adjust it.
- **Credential guards.** `cua` reads the target facts itself (page URL of the element's frame or the app
  bundle id, and whether the field is masked), never from model arguments. The broker fills only items whose
  Bitwarden URI rules match (phishing guard), puts passwords only into masked fields, rate-limits fills
  (20 per minute) and re-checks the page origin inside the page right before the value is set. The model gets
  `filled` or `refused: <reason>`; there is no reveal API. Password values are never rendered in tab state, and
  `tab.evaluate` is disabled on a tab after a fill until it navigates.
- **Audit log.** Every fill attempt is recorded in `~/.local/state/agent-secrets/audit.jsonl` (0600): time,
  item, field, target origin, result and caller. Values are never logged.
- **Limits.** The `cua` REPL runs as the user. A model with an unrestricted shell as the same user could read the
  vault's unlock files. The guards stop leaks through the tool interface and injected instructions, not a
  malicious local process.

## Benchmarks

Measured 2026-11-24 on an Apple silicon Mac that was also running other jobs. Tokens are characters / 4.

| Operation | Time | Tokens |
|---|---|---|
| Brave page state, old path (AX tree of the Brave window) | ~650 ms | ~8.2k |
| Brave page state, tab path (Wikipedia article, visible elements) | 49 ms | ~2.0k |
| same, `viewport: true` | 42 ms | ~1.7k |
| `tab.query("…")` | 190 ms | ~50 |
| re-read of an unchanged tab (diff) | 24 ms | ~10 |
| 3 agents in parallel, each fills, selects, checks, submits and reads its own background tab | 312 ms wall | |
| Background-tab screenshot / 2.5 s recording | 110–180 ms / 19 frames | |
| `type_text` into a WebKit field in a background app | 150–280 ms (was 680–1650) | |
| Click (no read-back) | 60–150 ms | |
| Park a window on the agent display again in a session | 450–880 ms (was 3.3–6.3 s) | |
| Credential fill (username, password, TOTP), first use including vault unlock | 1.5–3.5 s for all three | |

Reproduce: `node scripts/cua/bench/tab-tree.mjs`, `node scripts/cua/tests/e2e/parallel-tabs.mjs`,
`node scripts/cua/tests/e2e/credential-fill.mjs`, `scripts/dev/focus-gate.sh --via cua --bench 6`.

## Checks

- `./scripts/ci.sh` (docs, hygiene, shell and JS syntax, node tests including `scripts/cua/tests`, agent-secrets
  unit tests) and `swift test --filter ForkPolicyTests`.
- `scripts/dev/focus-gate.sh [--via cua]`: drives an invisible WebKit fixture (never shown, never activated)
  through the full action set and fails on any front-app change or leftover display.

## Credits

- [iFurySt/open-computer-use](https://github.com/iFurySt/open-computer-use) (MIT): the Computer Use service this fork builds on.
- [iFurySt/open-browser-use](https://github.com/iFurySt/open-browser-use) (MIT): the browser extension and native host behind the tab path.
- [trycua/cua](https://github.com/trycua/cua) Cua Driver (MIT): the SkyLight event recipes and the focus-guard approach.
  See [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

# Upstream: open-computer-use

[![English](https://img.shields.io/badge/English-Click-yellow)](./README.md)
[![简体中文](https://img.shields.io/badge/简体中文-点击查看-orange)](./README.zh-CN.md)
[![Release](https://img.shields.io/github/v/release/iFurySt/open-computer-use)](https://github.com/iFurySt/open-computer-use/releases)
[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/iFurySt/open-computer-use)
<a href="https://llmapis.com?source=https%3A%2F%2Fgithub.com%2FiFurySt%2Fopen-computer-use" target="_blank"><img src="https://llmapis.com/api/badge/iFurySt/open-computer-use" alt="LLMAPIS" width="20" /></a>

> [!TIP]
> Interested in Browser Use? Check out [open-browser-use](https://github.com/iFurySt/open-codex-browser-use).

---

`open-computer-use` is an open-source `Computer Use` service wrapped as `MCP`. Any AI agent or MCP client can use it to run Computer Use on macOS, Linux, and Windows.

This project was inspired by OpenAI's [Codex Computer Use](https://openai.com/index/codex-for-almost-everything/). It showed that non-intrusive CUA can be built on top of Accessibility, so I decided to build an open-source version.

I started this repo with my [harness template](https://github.com/iFurySt/harness-template), a template for quickly spinning up AI-first projects. It has been one of our most useful workflows lately, especially for nearly 100% AI-generated projects. I also wrote [a post](https://www.ifuryst.com/blog/2026/speedrunning-the-ai-era/) about the methodology behind it.

## Demos

### Codex App and Codex CLI

[![Open Computer Use custom demo cover](./docs/generated/readme-assets/open-computer-use-demo-cover.png)](https://youtu.be/2s6aVpGiwaQ)

<sub><em>`open-computer-use` used as Computer Use in Codex App and Codex CLI, matching the official experience.</em></sub>

### Gemini CLI

https://github.com/user-attachments/assets/eacb3b15-f939-46c7-b3b3-6f876977a58d

<sub><em>Gemini CLI connects to `open-computer-use` through MCP and runs full Computer Use actions.</em></sub>

### Linux

https://github.com/user-attachments/assets/e036b1c8-2200-4896-abd4-19225915cf66

<sub><em>`open-computer-use` running on Linux.</em></sub>

### Locked Use

Locked Use is now supported on macOS. `OCU` temporarily unlocks your Mac after it has been locked so the agent can continue working, with protective services such as a full-screen shield in place during use.

![Open Computer Use Locked Use screen](./docs/assets/ocu-locked-use.webp)

See the [Locked Use guide](docs/locked-use.en.md) for setup, installed components, and permissions

## Quick Start

```bash
npm i -g open-computer-use
```

```bash
# Or on macOS with Homebrew
brew tap ifuryst/open-computer-use
brew install open-computer-use
```

> [!IMPORTANT]
> The macOS runtime requires macOS 14.0 or later.

**On macOS, run it once and grant `Accessibility` and `Screen Recording`. Windows and Linux do not need this step.**

```bash
open-computer-use
# or
ocu
```

Before using it, install it into your agent:

```bash
# Install into Codex by writing to ~/.codex/config.toml
open-computer-use install-codex-mcp
ocu install-codex-mcp
```

Or add it to your own client manually:

```json
{
  "mcpServers": {
    "open-computer-use": {
      "command": "open-computer-use",
      "args": ["mcp"]
    }
  }
}
```

### Skill

Install the skill directly:

```bash
# Install for Codex
npx skills add iFurySt/open-computer-use -g -a codex --skill open-computer-use -y
npx skills ls -g -a codex | rg 'open-computer-use'
```

Install for Claude Code:

```bash
npx skills add iFurySt/open-computer-use -g -a claude-code --skill open-computer-use -y
```

Update an existing global install, including the Codex install created above:

```bash
npx skills update open-computer-use -g -y
```

You can also manually download and install the
[`open-computer-use` skill](./skills/open-computer-use).

## More

Besides the MCP JSON config above, you can also use the built-in commands:

```bash
# Install into Codex by writing to ~/.codex/config.toml
open-computer-use install-codex-mcp

# Install as a Codex plugin, mainly for Codex App
open-computer-use install-codex-plugin

# Install into Claude Code by writing to ~/.claude.json
open-computer-use install-claude-mcp

# Install into Gemini CLI for the current project by writing to ./.gemini/settings.json
open-computer-use install-gemini-mcp

# Install into Gemini CLI user config instead
open-computer-use install-gemini-mcp --scope user

# Install into opencode by writing to ~/.config/opencode/opencode.json (or the active config file)
open-computer-use install-opencode-mcp

# Call a single Computer Use tool and print the MCP-style JSON result
open-computer-use call list_apps
ocu call list_apps
open-computer-use call get_app_state --args '{"app":"TextEdit"}'

# Run a sequence in one process so element_index state can be reused
# Sequence runs sleep 1s between successful operations by default
open-computer-use call --calls '[{"tool":"get_app_state","args":{"app":"TextEdit"}},{"tool":"press_key","args":{"app":"TextEdit","key":"Return"}}]'
open-computer-use call --calls-file examples/textedit-overlay-seq.json --sleep 0.5

# Check permissions; onboarding only opens when something is missing
open-computer-use doctor

# macOS: query permission JSON without opening onboarding
ocu doctor --json

# Show help
open-computer-use -h
ocu -h
```

## Global Configuration

`ocu` supports global configuration starting with version 1.0.0 to accommodate different workflows and use cases. The default configuration file is `~/.config/ocu/config.json`. You can edit the file directly or use the `ocu config` subcommands. See the [configuration guide](docs/configuration.md) for details.

## Star History

<a href="https://www.star-history.com/?repos=iFurySt%2Fopen-computer-use&type=date&legend=top-left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=ifuryst/open-computer-use&type=date&theme=dark&legend=top-left" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=ifuryst/open-computer-use&type=date&legend=top-left" />
    <img alt="Star History Chart for open-computer-use" src="https://api.star-history.com/chart?repos=ifuryst/open-computer-use&type=date&legend=top-left" />
  </picture>
</a>

## License

[MIT](./LICENSE)
