---
name: cua
description: Operate Joshua's Mac apps and Brave tabs in the background (no focus steal, no pointer moves, no window raising) through the `cua` MCP server, and take screenshots or screen recordings of any window or tab. Use whenever a task needs a native Mac app, a logged-in Brave tab, a screenshot of something on his Mac, or a recording of a window. Not for public web pages (use web fetch or headless Playwright) or apps with a CLI/API.
---

# cua: background computer use on Joshua's Mac

Tools (MCP server `cua`, same on the Mac and on Yoga over ssh):
- `cua` — JavaScript REPL with the `cua` API. Use it for any multi-step work.
- `screenshot` — one window or tab as an image (app + title, window_id, or tab).
- `record` — start/stop an MP4 of one window or the visible tab of a Brave window.
- `cua_status` — backends, his presence (idle seconds), recordings. Call it when something fails.
- `cua_reset` — fresh REPL and diff baselines.

## How to work (fast and cheap)
1. Bind once, then batch. First call: `var app = await cua.getApp("Notes")` or `var tab = await cua.getTab("github")`.
   It prints the API once and the full state. Later calls: several actions in one call; the targets you
   acted on are re-read automatically and come back as a diff.
2. Act by element number from the latest state: `app.click(12)`, `app.setValue(5, "text")`,
   `tab.fill(3, "x")`, `tab.click(7)`. Numbers are renumbered on every read; diffs say how
   ("indexes renumbered: 40-90 → +2"). After navigation, read state before using numbers.
3. On big apps use `app.query({ text: "Send" })` instead of a full tree.
4. Screenshots cost ~1-1.5k tokens; trees and diffs usually 50-800. Look only when layout or visuals matter.
5. Use `var` for names you may reassign; bindings persist across calls until `cua_reset`.

## Safety (hard rules)
- Never act in the window or tab Joshua is using right now unless he asked for exactly that.
  `cua.listTabs()` marks the visible tab of each window with `*`; `cua_status` shows his idle time.
- Never launch apps or open windows while he is active (idle < 600 s). The tool never activates apps.
- Ask before sending, posting, paying, deleting, or changing account security. Passwords, 2FA,
  CAPTCHAs and password managers are his (password-manager apps are blocked).
- `tab.goto`, `tab.evaluate` and background-tab screenshots attach the debugger: Brave shows a
  "debugging this browser" bar while attached. Prefer `getAXState`/`click`/`fill`/`text`.

## Recordings
`var rec = await app.record({ fps: 8, maxSeconds: 120, maxMB: 100 }); ...; await rec.stop()` →
`{ path, seconds, frames, bytes }`. Files land on the Mac in `~/Library/Caches/cua/recordings/`;
from Yoga copy with `scp mac:<path> .`. Recording never focuses the window; a background tab must be
the visible tab of its window to be recorded.

## When something fails
- "Browser bridge is not running": the Open Browser Use extension/host is not connected in Brave.
- "element N no longer has the identity…": state changed; read again and retry with the new number.
- Timeouts: pass `timeout_ms` to the `cua` tool (max 300000) for long batches.
