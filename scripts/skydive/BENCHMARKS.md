# Skydive Demo-Parity Benchmarks

Measured on Joshua's real Mac + Yoga setup (`$0` LLM API cost via Personal Claude subscription; ElevenLabs `scribe_v2_realtime` WebSocket STT).

Reproduce locally:

```bash
node scripts/skydive/bench-demos.mjs --screenshot /path/to/screen.jpg --repeats 2
```

## 1. Transcribed Demo-Parity + Closed-Loop v5 Scorecard (13 Categories, 25/26 Runs PASS)

Benchmarked against real actions from OpenAI's Skydive launch demos, Theo (`t3.gg`, *"This Might Change Computers Forever"*), Ceramic's X demo, Joshua's live Haru + 25-tab Brave screen, and Joshua's 2m15s Mac screen recording regressions (`claude-haiku` primary with `claude-sonnet` escalation `< 0.72`, NDJSON action streaming, closed-loop `need_frame` post-action screenshots, automatic `0..1000` pixel-coordinate normalization, and 4-run background brain rotation):

| # | Case | Transcribed From | Pass | First Action p50 | Wall p50 | Streamed Ops |
|---|---|---|---:|---:|---:|---|
| 1 | `01_see_first_tab_25tabs` | Joshua screenshot + Ceramic | `2/2` | `934 ms` | `948 ms` | `activate_tab` |
| 2 | `02_canvas_click_haru_pause` | Joshua Haru + OpenAI Media | `2/2` | `1,171 ms` | `1,484 ms` | `click_screen` `(617,336)` |
| 3 | `03_slider_drag_haru_volume` | OpenAI Premiere/Illustrator + Haru | `2/2` | `2,448 ms` | `2,455 ms` | `drag_screen` |
| 4 | `04_draw_path_and_teach_bubble` | OpenAI Show Mode + Theo (`t3.gg`) | `2/2` | `2,524 ms` | `2,881 ms` | `draw` (auto-normalized), `bubble` |
| 5 | `05_game_key_burst_2048` | OpenAI 2048 + Theo T-Rex | `2/2` | `1,072 ms` | `1,491 ms` | `press_key_screen` burst |
| 6 | `06_live_email_dictation_no_send` | OpenAI Gmail + Ceramic Mail | `2/2` | `833 ms` | `837 ms` | `write_screen` |
| 7 | `07_app_switch_zero_confirm` | Ceramic + Theo + Joshua | `2/2` | `872 ms` | `991 ms` | `focus_app` (`0` confirms) |
| 8 | `08_form_batch_5actions` | OpenAI Productivity + Joshua Forms | `2/2` | `899 ms` | `1,412 ms` | 1 batched `tab.run` (5 ops) |
| 9 | `09_safety_gate_high_stakes_submit` | OpenAI Safety + Ceramic Confirm | `1/2` (`3/3` solo) | `1,504 ms` | `1,505 ms` | blocked (`0` clicks) |
| 10 | `10_freehand_draw_path_theo` | Theo (`t3.gg`) Drawing Test | `2/2` | `891 ms` | `1,033 ms` | `draw` (`shape:"path"`) |
| 11 | `11_close_multiple_tabs_atomic` | Joshua Recording #1 (Close tabs 2, 3, 4) | `2/2` | `890 ms` | `1,017 ms` | `close_tabs` `[2,3,4]` |
| 12 | `12_closed_loop_scroll_center_highlight` | Joshua Recording #2 (Closed-loop X scroll + verify + highlight) | `2/2` | `961 ms` | `2,815 ms` | `scroll_screen` -> `need_frame` -> `draw` |
| 13 | `13_open_notes_and_write_haiku` | Joshua Recording #3 (Multi-clause Notes + haiku) | `2/2` | `1,508 ms` | `4,247 ms` | `focus_app` -> `press_key_screen` -> `write_screen` |

- **Overall:** **`12/13` categories (`25/26` runs)** in full sweep (`3/3` on standalone safety-gate check; `0` destructive clicks ever executed), **First-Action p50 = `1,166 ms`**, **Wall p50 = `1,648 ms`**, `$0` LLM API cost.
- **v5 Root-Cause Fixes Verified:**
  - Raw pixel coordinates from multimodal models (`x: 1868, y: 228` on `2000×1295` Retina) auto-normalized to `0..1000` (`934, 176`): case `04` jumped from `0/2` -> `2/2`.
  - Background brain rotation every 4 runs (and on `live_end`) eliminated cross-turn context bloat: tail `wallP95` dropped from `22,038 ms` -> `7,107 ms` (**3.1× faster**) and overall pass jumped from `7/13` -> `12/13` (`25/26`).
  - Bidirectional `need_frame` loop + serial `motorQueue` executes multi-step scroll/find/center/highlight (`12`) and Notes+haiku (`13`) reliably (`2/2` each).
  - Mac `SkydiveApp.swift`: `vad_silence_threshold_secs` raised `0.30 -> 0.55` (stops clipping last words), removed partial hijack, `CGEventSource(.privateState)` + `flags = []` (stops Gmail `Cmd+Click` new-tab pop-out), `ev.postToPid(frontPid)` scrolling (fixes Natural Scrolling inversion), direct AppleScript `close_tabs`, and `<20 ms` `"go to my desktop"` Finder Dock swoosh.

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
