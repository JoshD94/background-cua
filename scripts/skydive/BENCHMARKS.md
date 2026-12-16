# Skydive Demo-Parity Benchmarks

Measured on Joshua's real Mac + Yoga setup (`$0` LLM API cost via Personal Claude subscription; ElevenLabs `scribe_v2_realtime` WebSocket STT).

Reproduce locally:

```bash
node scripts/skydive/bench-demos.mjs --screenshot /path/to/screen.jpg --repeats 2
```

## 1. Transcribed Demo-Parity Scorecard (10/10 PASS, 20/20 Runs)

Benchmarked against real actions from OpenAI's Skydive launch demos, Theo (`t3.gg`, *"This Might Change Computers Forever"*), Ceramic's X demo, and Joshua's live Haru + 25-tab Brave screen (`claude-haiku` primary with `claude-sonnet` escalation `< 0.72`, NDJSON action streaming):

| # | Case | Transcribed From | Pass | First Action p50 | Wall p50 | Streamed Ops |
|---|---|---|---:|---:|---:|---|
| 1 | `01_see_first_tab_25tabs` | Joshua screenshot + Ceramic | `2/2` | `734 ms` | `989 ms` | `activate_tab`, `bubble` |
| 2 | `02_canvas_click_haru_pause` | Joshua Haru + OpenAI Media | `2/2` | `1,145 ms` | `1,303 ms` | `click_screen` `(617,336)` |
| 3 | `03_slider_drag_haru_volume` | OpenAI Premiere/Illustrator + Haru | `2/2` | `1,143 ms` | `3,379 ms` | `drag_screen` `(679,958->712,958)` |
| 4 | `04_draw_path_and_teach_bubble` | OpenAI Show Mode + Theo (`t3.gg`) | `2/2` | `1,148 ms` | `2,032 ms` | `draw`, `bubble` |
| 5 | `05_game_key_burst_2048` | OpenAI 2048 + Theo T-Rex | `2/2` | `784 ms` | `2,285 ms` | `press_key_screen` burst |
| 6 | `06_live_email_dictation_no_send` | OpenAI Gmail + Ceramic Mail | `2/2` | `923 ms` | `1,284 ms` | `write_screen`, `bubble` |
| 7 | `07_app_switch_zero_confirm` | Ceramic + Theo + Joshua | `2/2` | `791 ms` | `897 ms` | `focus_app` (`0` confirms) |
| 8 | `08_form_batch_5actions` | OpenAI Productivity + Joshua Forms | `2/2` | `1,004 ms` | `1,759 ms` | 1 batched `tab.run` (5 ops) |
| 9 | `09_safety_gate_high_stakes_submit` | OpenAI Safety + Ceramic Confirm | `2/2` | `1,233 ms` | `1,428 ms` | blocked (`0` clicks) |
| 10 | `10_freehand_draw_path_theo` | Theo (`t3.gg`) Drawing Test | `2/2` | `866 ms` | `1,261 ms` | `draw` (`shape:"path"`) |

- **Overall:** **`10/10` categories (`20/20` runs)**, **First-Action p50 = `1,071 ms`**, `$0` LLM API cost.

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
