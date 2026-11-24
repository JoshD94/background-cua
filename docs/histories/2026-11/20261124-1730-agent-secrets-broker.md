## [2026-11-24 17:30] | Task: add agent-secrets credential broker

### 🤖 Execution Context
* **Agent ID**: `secrets-lane worker`
* **Base Model**: `claude-opus-5-5`
* **Runtime**: `Claude Code (T3 worker), Linux host + macOS over ssh`

### 📥 User Query
> Let background computer-use agents log in with the user's Bitwarden vault without secrets entering the
> model's context; resist phishing and prompt injection; password-based equivalents for Touch ID prompts.

### 🛠 Changes Overview
**Scope:** `packages/agent-secrets` (new, Python 3.9 stdlib, macOS), `skills/agent-secrets`

**Key Actions:**
- **Broker**: `fill_credential` / `get_totp` type vault values straight into a field; the result is only
  `filled`. Guards: page origin from the UI (nearest web area URL, or bundle id via `macapp://`), Bitwarden URI
  match rules, masked-field-only passwords, folder/deny policy, rate limit, post-fill page check, audit log.
- **Vault**: `bw` CLI with its own data dir; API-key login, master-password unlock, cached 0600 session,
  LaunchAgent lock-when-idle and periodic sync.
- **Engines**: Agent Hands socket backend; `agent-secrets engine` pipe for servers that keep their own UI
  session (resolve with the same guards, engine types the value).
- **Privileged**: `sudo -A` askpass helper that answers only sudo; keychain unlock through Security.framework.
- **Tests**: unit tests with fake vault/engine; e2e harness with a disposable Vaultwarden (Docker) and an
  isolated Brave instance.

### 🧠 Design Intent (Why)
The model should decide where to log in, never what the password is. The origin check uses facts the browser
reports, so injected text cannot redirect a fill. Unattended unlock means the unlock credentials sit on disk
for the same user; the README states that boundary plainly.

### 📁 Files Modified
- `packages/agent-secrets/**`
- `skills/agent-secrets/SKILL.md`
