## [2026-11-24 17:30] | Task: Fork: background-only macOS control

### 🤖 Execution Context
* **Agent ID**: `claude-code worker (JoshD94 fork)`
* **Base Model**: `claude-opus-5-5`
* **Runtime**: `Claude Code CLI`

### 📥 User Query
> Make the fork the best background computer-use tool for Claude on a Mac the user is using at the
> same time: never take focus, move the pointer or raise windows; target one window of an app; fix
> type_text into web textareas; guard against focus steals; refuse input near secure prompts; add a
> blocklist; add a focus regression gate.

### 🛠 Changes Overview
**Scope:** `packages/OpenComputerUseKit`, `scripts/dev`, docs, skills

**Key Actions:**
- **Background policy**: activation recovery, raise/main click fallback, app auto-launch and the
  cursor overlay are off unless the host opts in (`BackgroundPolicy.swift`).
- **Focus guard**: every app call checks WindowServer's front process and the user's key window and
  hands them back when the target took them (`FocusGuard.swift`, approach from Cua Driver).
- **Window targeting**: `window_id` / `window_title` on all app tools; `window_id=` line in state.
- **type_text element_index**: AX focus + insert + read-back, sky_key fallback.
- **Safety**: secure input / system prompt refusal, wider default blocklist, `apps.*` config.
- **Gate**: `scripts/dev/focus-gate.sh` (`make focus-gate`), WindowServer-based `focus-watch`.

### 🧠 Design Intent (Why)
Upstream recovers a missing window by activating and raising the app and launches apps on demand;
both take the user's focus. The fork's user works on the same Mac, so the default is never to change
what they see, and anything that does happen anyway is undone and reported.

### 📁 Files Modified
- `packages/OpenComputerUseKit/Sources/OpenComputerUseKit/BackgroundPolicy.swift`
- `packages/OpenComputerUseKit/Sources/OpenComputerUseKit/FocusGuard.swift`
- `packages/OpenComputerUseKit/Sources/OpenComputerUseKit/WindowTargeting.swift`
- `packages/OpenComputerUseKit/Sources/OpenComputerUseKit/ComputerUseService.swift`
- `packages/OpenComputerUseKit/Sources/OpenComputerUseKit/ComputerUseToolDispatcher.swift`
- `packages/OpenComputerUseKit/Sources/OpenComputerUseKit/AccessibilitySnapshot.swift`
- `packages/OpenComputerUseKit/Sources/OpenComputerUseKit/AppDiscovery.swift`
- `scripts/dev/focus-gate.sh`, `scripts/dev/focus_gate.py`, `scripts/dev/focus-watch.swift`
