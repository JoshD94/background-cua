# background-cua

Lets an AI agent use the apps and browser tabs on your Mac in the background while you keep working:
it never steals your mouse, keyboard or screen.

Background computer use on one Mac: the `cua` MCP server, the signed Open Computer Use app,
and the Brave extension + native messaging host (`browser/`). Native apps go through accessibility
and Brave tabs through `browser/`; nothing takes focus, raises a window, moves the pointer or
switches the user's tabs.

See `AGENTS.md` (and `browser/AGENTS.md`) for layout, verify and install, and `skills/cua/SKILL.md` for how agents use it.

Forked from [open-computer-use](https://github.com/iFurySt/open-computer-use) and
[open-browser-use](https://github.com/iFurySt/open-browser-use) (MIT); see `NOTICE`,
`LICENSE` and `THIRD_PARTY_NOTICES.md`.
