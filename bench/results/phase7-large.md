# Chaos Benchmark Results

- **Generated:** 2026-12-09T07:24:07.145Z
- **Version:** `0.1.0`
- **Matrix:** `custom`
- **Browsers:** chromium, firefox
- **Download Types:** `direct-large` (default 6.0 MB)
- **Total Runs:** 4 | **Passed:** 4 (100%) | **SHA-256 Exact Match:** 4/4
- **Avg / Max Overhead:** 1.005x / 1.012x
- **Avg / Max Resume:** 1152 ms / 2074 ms
- **Silent Corruption:** 0

## Baseline Comparison

| Suite | Runs | Passed | Pass Rate |
| :--- | ---: | ---: | ---: |
| Baseline (Phase 0) | 40 | 17 | 42.5% |
| This run | 4 | 4 | 100% |
| Delta | | | +57.5 pp |

## By Fault Class

| Class | Runs | Passed | Pass Rate |
| :--- | ---: | ---: | ---: |
| baseline | 2 | 2 | 100% |
| crash | 2 | 2 | 100% |

| Browser | Type | Fault | Pass | SHA-256 Match | Final State | Overhead | Resume (ms) | Error / Notes |
| :--- | :--- | :--- | :---: | :---: | :--- | :---: | :---: | :--- |
| chromium | `direct-large` | `none` | PASS | YES | `completed` | 1x | - | - |
| chromium | `direct-large` | `sigkill` | PASS | YES | `completed` | 1.012x | 230 | - |
| firefox | `direct-large` | `none` | PASS | YES | `completed` | 1x | - | - |
| firefox | `direct-large` | `sigkill` | PASS | YES | `completed` | 1.008x | 2074 | - |
