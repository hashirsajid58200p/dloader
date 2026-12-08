# Chaos Benchmark Results

- **Generated:** 2026-12-08T16:17:43.618Z
- **Version:** `0.1.0`
- **Browsers:** chromium, firefox
- **Download Types:** `direct` (8.0 MB)
- **Total Runs:** 22 | **Passed:** 20 (90.9%) | **SHA-256 Exact Match:** 20/22

| Browser | Type | Fault | Pass | SHA-256 Match | Final State | Overhead | Resume (ms) | Error / Notes |
| :--- | :--- | :--- | :---: | :---: | :--- | :---: | :---: | :--- |
| chromium | `direct` | `none` | PASS | YES | `completed` | 1x | - | - |
| chromium | `direct` | `sigkill` | PASS | YES | `completed` | 1.625x | 524 | - |
| chromium | `direct` | `close` | PASS | YES | `completed` | 1.875x | 513 | - |
| chromium | `direct` | `offline` | PASS | YES | `completed` | 1x | - | - |
| chromium | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.375x | 1017 | - |
| chromium | `direct` | `drop` | PASS | YES | `completed` | 1.125x | - | - |
| chromium | `direct` | `stall` | PASS | YES | `completed` | 1.125x | - | - |
| chromium | `direct` | `expire` | FAIL | NO FILE | `error` | 0.406x | - | URL expired while offline (HTTP 403) |
| chromium | `direct` | `etag-change` | PASS | YES | `completed` | 2.383x | 1271 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `throttle` | PASS | YES | `completed` | 1x | - | - |
| firefox | `direct` | `none` | PASS | YES | `completed` | 1x | - | - |
| firefox | `direct` | `sigkill` | PASS | YES | `completed` | 2x | 2451 | - |
| firefox | `direct` | `close` | PASS | YES | `completed` | 2x | - | - |
| firefox | `direct` | `offline` | PASS | YES | `completed` | 1x | 1044 | - |
| firefox | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.375x | - | - |
| firefox | `direct` | `drop` | PASS | YES | `completed` | 1.125x | - | - |
| firefox | `direct` | `stall` | PASS | YES | `completed` | 1.125x | - | - |
| firefox | `direct` | `expire` | FAIL | NO FILE | `error` | 0x | - | Probe failed with HTTP 403 |
| firefox | `direct` | `etag-change` | PASS | YES | `completed` | 1.633x | 6 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `throttle` | PASS | YES | `completed` | 1x | - | - |
