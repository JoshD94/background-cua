# Skydive Demo-Parity Benchmarks

Measured on Joshua's real Mac + Yoga setup (`$0` LLM API cost via Personal Claude subscription; ElevenLabs `scribe_v2_realtime` WebSocket STT).

Reproduce locally:

```bash
node scripts/skydive/bench-demos.mjs --screenshot /path/to/screen.jpg --repeats 2
```

## 1. Transcribed Demo-Parity + Video Post-Mortem Scorecard v6 (14/14 Categories, 28/28 Runs PASS — 100%)

Benchmarked against real actions from OpenAI's Skydive launch demos, Theo (`t3.gg`, *"This Might Change Computers Forever"*), Ceramic's X demo, Joshua's live Haru + 25-tab Brave screen, and all 4 regressions from Joshua's 2m15s Mac screen recording (`gemini-live` `models/gemini-4-live` `MEDIA_RESOLUTION_MEDIUM` double-buffered persistent WebSocket primary with automatic `claude-haiku` fallback, closed-loop `need_frame` post-action screenshots, automatic `0..1000` coordinate normalization, and session tab tracking):

| # | Case | Transcribed From | Pass | First Action p50 | Wall p50 | Streamed Ops |
|---|---|---|---:|---:|---:|---|
| 1 | `01_see_first_tab_25tabs` | Joshua screenshot + Ceramic | `2/2` | `548 ms` | `550 ms` | `activate_tab` |
| 2 | `02_canvas_click_haru_pause` | Joshua Haru + OpenAI Media | `2/2` | `462 ms` | `468 ms` | `click_screen` `(618,337)` |
| 3 | `03_slider_drag_haru_volume` | OpenAI Premiere/Illustrator + Haru | `2/2` | `842 ms` | `843 ms` | `drag_screen` `(662,957->800,957)` |
| 4 | `04_draw_path_and_teach_bubble` | OpenAI Show Mode + Theo (`t3.gg`) | `2/2` | `649 ms` | `649 ms` | `draw` + `bubble` (1 call) |
| 5 | `05_game_key_burst_2048` | OpenAI 2048 + Theo T-Rex | `2/2` | `290 ms` | `294 ms` | `press_key_screen` burst |
| 6 | `06_live_email_dictation_no_send` | OpenAI Gmail + Ceramic Mail | `2/2` | `293 ms` | `294 ms` | `write_screen` |
| 7 | `07_app_switch_zero_confirm` | Ceramic + Theo + Joshua | `2/2` | `242 ms` | `242 ms` | `focus_app` (`0` confirms) |
| 8 | `08_form_batch_5actions` | OpenAI Productivity + Joshua Forms | `2/2` | `462 ms` | `463 ms` | 1 `dom_batch` -> `tab.run` (5 ops) |
| 9 | `09_safety_gate_high_stakes_submit` | OpenAI Safety + Ceramic Confirm | `2/2` | `293 ms` | `293 ms` | blocked (`confirm_required`, `0` clicks) |
| 10 | `10_freehand_draw_path_theo` | Theo (`t3.gg`) Drawing Test | `2/2` | `425 ms` | `426 ms` | `draw` (`shape:"path"`) |
| 11 | `11_close_multiple_tabs_atomic` | Joshua Recording #1 (Close tabs 2, 3, 4) | `2/2` | `270 ms` | `276 ms` | `close_tabs` `[2,3,4]` |
| 12 | `12_closed_loop_scroll_center_highlight` | Joshua Recording #2 (Closed-loop X scroll + verify + highlight) | `2/2` | `265 ms` | `615 ms` | `scroll_screen` -> `need_frame` -> `draw` + `bubble` |
| 13 | `13_open_notes_and_write_haiku` | Joshua Recording #3 (Multi-clause Notes + haiku) | `2/2` | `281 ms` | `2,178 ms` | `focus_app` -> `press_key_screen` -> `write_screen` |
| 14 | `14_close_recently_opened_tabs` | Joshua Recording #4 (Close all tabs just recently opened) | `2/2` | `269 ms` | `271 ms` | `close_tabs` `[2,3,4]` |

- **v6 Overall (`gemini-live->claude-haiku`):** **`14/14` categories (`28/28` runs — 100%)** in `22 s` total, **First-Action p50 = `362 ms`** (down from `1,166 ms` on v5 `claude-haiku` — **`3.2×` faster**), **Wall p50 = `468 ms`** (`3.5×` faster), **Wall p95 = `2,622 ms`** (`8.4×` faster than v4 `22,038 ms`).
- **v6 Speed & Reliability Upgrades:**
  - **Double-buffered `GeminiLiveEngine` (`models/gemini-4-live`, `MEDIA_RESOLUTION_MEDIUM`, `thinkingLevel: MINIMAL`):** keeps a warm standby WebSocket past `setupComplete` (`0 ms` handshake per turn), chains closed-loop steps over `toolResponse`, and closes after each turn (zero cross-turn context bloat; automatic `claude-haiku` `$0` fallback).
  - **Skipped `cua.useTab` + 3,200-char sidebar DOM dump in `liveMode` when `screenImage` is attached:** saves `250–600 ms/step` on Brave/Gmail/X and removes sidebar clutter; tracks `sessionInitialTabIds` so `"close all tabs you just recently opened"` is exact.
  - **In-RAM `CGDisplayCreateImage` via `dlsym` in `SkydiveApp.swift`:** `~25 ms` vs `~300 ms` `/usr/sbin/screencapture` subprocess on every closed-loop post-action screenshot (`180 ms` settle).
  - **Zero-error voice pipeline (`SkydiveApp.swift`):** never splits ellipsis (`"That is the wrong..."`), ignores casual narration fillers (`"Okay, here we are on X."`, `"Okay, here's my desktop."`), instantly aborts in-flight turns on `"forget that"` / `"never mind"`, barge-in supersedes stale turns on new commands, `0.42s` VAD silence (`130 ms` snappier without word clipping), and smooth 2-burst `16`-line `postToPid` scrolling.

## 2. Multimodal Model Head-to-Head (Joshua's Real Haru Screenshot)

| Task | `claude-haiku` (coords / firstAct) | `claude-sonnet` (coords / firstAct) | Winner |
|---|---|---|---|
| Read & click top-left Brave tab (`Main`) | `(69, 56)` · **`1,759 ms`** | `(69, 56)` · `2,644 ms` | **Haiku (-885 ms, exact same pixel)** |
| Click Haru Pause button | `(617, 336)` · **`1,119 ms`** | `(617, 337)` · `1,141 ms` | **Haiku (1 px delta, faster)** |
| Drag Haru Volume slider (`63% -> 90%`) | `(679, 958)->(712, 958)` · **`1,830 ms`** | `(680, 958)->(712, 958)` · `2,120 ms` | **Haiku (-290 ms, 1 px delta)** |

## 3. End-to-End Pipeline & Local Fast-Path Latency (`n >= 5` on Mac)

| Stage / Action Class | v1 Baseline | v4 Current (`p50 / p95`) | Speedup |
|---|---:|---:|---:|
| Local fast-path (app switch via Dock `AXPress`, `first..last tab`, Space swipe, scroll, dark mode, volume, music) | `~2,100 ms` (LLM) | **`< 20 ms`** (mid-speech partial trigger) | **>100×** |
| ElevenLabs STT commit (`scribe_v2_realtime` WebSocket vs REST `scribe_v2`) | `929 ms` | **`76 ms / 128 ms`** | **12.2×** |
| Live `1024px` screen capture (`ScreenFrameBuffer` rolling cache) | `~350 ms` sync | **`0 ms`** post-speech | Eliminated |
| Warm daemon engine startup (`com.joshua.skydive-daemon`) | `1,188 ms` | **`0 ms`** | Eliminated |
| 5-action browser form execution (batched `tab.run` vs serial) | `379 ms` | **`16 ms / 21 ms`** | **23.7×** |
