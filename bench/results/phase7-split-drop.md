# Chaos Benchmark Results

- **Generated:** 2026-12-09T06:51:52.622Z
- **Version:** `0.1.0`
- **Matrix:** `custom`
- **Browsers:** chromium, firefox
- **Download Types:** `split` (default 3.0 MB)
- **Total Runs:** 2 | **Passed:** 2 (100%) | **SHA-256 Exact Match:** 2/2
- **Avg / Max Overhead:** 1.333x / 1.333x
- **Avg / Max Resume:** 8 ms / 12 ms
- **Silent Corruption:** 0

## Baseline Comparison

| Suite | Runs | Passed | Pass Rate |
| :--- | ---: | ---: | ---: |
| Baseline (Phase 0) | 40 | 17 | 42.5% |
| This run | 2 | 2 | 100% |
| Delta | | | +57.5 pp |

## By Fault Class

| Class | Runs | Passed | Pass Rate |
| :--- | ---: | ---: | ---: |
| network | 2 | 2 | 100% |

| Browser | Type | Fault | Pass | SHA-256 Match | Final State | Overhead | Resume (ms) | Error / Notes |
| :--- | :--- | :--- | :---: | :---: | :--- | :---: | :---: | :--- |
| chromium | `split` | `drop` | PASS | YES | `completed` | 1.333x | 4 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `split` | `drop` | PASS | YES | `completed` | 1.333x | 12 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
