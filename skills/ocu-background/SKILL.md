---
name: ocu-background
description: Operate Mac apps (native apps and browsers, including the user's logged-in Brave/Chrome) in the background through the `ocu` MCP server (JoshD94 fork of Open Computer Use) without taking the user's focus. Use whenever a task needs a Mac GUI app or a logged-in website that has no API, while the user keeps working on the same Mac.
---

# ocu: background computer use on the user's Mac

The user is working on this Mac at the same time. Every tool acts through accessibility and
per-process events: it never moves the pointer, never activates or raises an app, and never
launches one. A focus guard undoes any app that activates itself and reports it.

## Loop

1. `list_apps` once if unsure of the app's name. Pass `app` as a name, bundle id, or `pid:1234`.
2. `get_app_state(app, include_screenshot=false)` first. Lines are `<index> <role> <label>`; the
   `window_id=` line names the window read and lists the app's other windows.
3. Act by index: `click`, `set_value`, `type_text(element_index=…)`, `press_key`, `scroll`,
   `select_text`, `perform_secondary_action`. Results carry the updated state: read it instead of
   calling `get_app_state` again.
4. Ask for a screenshot only to check something visual (`include_screenshot=true`).
   Background and covered windows capture fine.

## Windows

- Work in your own window. Name it with `window_id` (or `window_title`) on `get_app_state`; later
  calls for that app stay on it until `get_app_state` is called without a window. A target that
  matches nothing or several windows is an error, never a silent switch to the user's window.
- Never click tabs, the address bar or menus in a window the user is using.
- A covered or other-Space browser window hides its web content. Park it once with
  `get_app_state(window_placement="agent_display")` (needs `virtualDisplay.enabled`); it renders
  on an invisible display. `window_placement="restore"` puts it back.

## Text

- Prefer `set_value` for plain fields. For web textareas, rich editors and chat boxes use
  `type_text(element_index=N, text=…)`: it focuses that element through accessibility, inserts at
  its caret and reads it back. `type_text` without `element_index` types into the app's focused
  element and is refused when that element is in another window than yours.
- `press_key` uses xdotool names (`Return`, `Tab`, `cmd+a`).
- Avoid opening menus and dropdowns (popup buttons, `<select>`, context menus): an open menu holds
  the keyboard and the user's typing stops landing. Set a dropdown with `set_value` where it is
  settable.

## Stop and ask the user

- Any refusal: secure input or a system auth/consent prompt is up, or the app is blocked
  (password managers, Keychain, terminals, System Settings). Don't retry around it.
- A `focus guard reverted` or `focus warning` note in a result: stop and report it.
- Passwords, 2FA, Touch ID, CAPTCHAs, payments, sending, posting, deleting, or changing account
  security, unless the user approved that exact action.
- The app isn't running (ocu never launches apps).

## Speed

- `include_screenshot=false` and the default `text_limit` keep reads small; raise `text_limit`
  (or `"max"`) only for long text. `query(app, text|role)` finds one control without a full tree.
- CLI batches: `ocu call --calls '[…]'` runs several calls in one session and reports
  `elapsed_ms` per call.
