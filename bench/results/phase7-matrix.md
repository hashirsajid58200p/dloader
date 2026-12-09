# Chaos Benchmark Results

- **Generated:** 2026-12-09T06:51:28.670Z
- **Version:** `0.1.0`
- **Matrix:** `phase7`
- **Browsers:** chromium, firefox
- **Download Types:** `direct,direct-large,hls,hls-aes,dash-template,split` (default 3.0 MB)
- **Total Runs:** 124 | **Passed:** 122 (98.4%) | **SHA-256 Exact Match:** 120/124
- **Avg / Max Overhead:** 1.435x / 2.667x
- **Avg / Max Resume:** 693 ms / 2314 ms
- **Silent Corruption:** 0

## Baseline Comparison

| Suite | Runs | Passed | Pass Rate |
| :--- | ---: | ---: | ---: |
| Baseline (Phase 0) | 40 | 17 | 42.5% |
| This run | 124 | 122 | 98.4% |
| Delta | | | +55.9 pp |

## By Fault Class

| Class | Runs | Passed | Pass Rate |
| :--- | ---: | ---: | ---: |
| baseline | 12 | 12 | 100% |
| crash | 42 | 42 | 100% |
| network | 34 | 32 | 94.1% |
| server | 32 | 32 | 100% |
| constraint | 4 | 4 | 100% |

| Browser | Type | Fault | Pass | SHA-256 Match | Final State | Overhead | Resume (ms) | Error / Notes |
| :--- | :--- | :--- | :---: | :---: | :--- | :---: | :---: | :--- |
| chromium | `direct` | `none` | PASS | YES | `completed` | 1x | - | - |
| chromium | `direct` | `sigkill` | PASS | YES | `completed` | 2.667x | 219 | - |
| chromium | `direct` | `close` | PASS | YES | `completed` | 2.667x | 219 | - |
| chromium | `direct` | `window-close` | PASS | YES | `completed` | 1x | 1088 | - |
| chromium | `direct` | `host-respawn` | PASS | YES | `completed` | 2.667x | 1067 | - |
| chromium | `direct` | `offline` | PASS | YES | `completed` | 1x | - | - |
| chromium | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.063x | - | - |
| chromium | `direct` | `drop` | PASS | YES | `completed` | 1.333x | - | - |
| chromium | `direct` | `stall` | PASS | YES | `completed` | 1.3x | - | - |
| chromium | `direct` | `slow` | PASS | YES | `completed` | 1x | 4 | - |
| chromium | `direct` | `throttle` | PASS | YES | `completed` | 1x | 4 | - |
| chromium | `direct` | `http-503` | PASS | YES | `completed` | 1x | 3 | - |
| chromium | `direct` | `expire` | PASS | YES | `completed` | 1.063x | - | expireTtlMs=8000; - |
| chromium | `direct` | `etag-change` | PASS | YES | `completed` | 2.125x | 1268 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct-large` | `none` | PASS | YES | `completed` | 1x | - | - |
| chromium | `direct-large` | `sigkill` | PASS | YES | `completed` | 1.333x | 223 | - |
| chromium | `direct-large` | `close` | PASS | YES | `completed` | 1.333x | 220 | - |
| chromium | `direct-large` | `drop` | PASS | YES | `completed` | 1.083x | - | - |
| chromium | `direct-large` | `stall` | PASS | YES | `completed` | 1.083x | - | - |
| chromium | `direct-large` | `offline` | PASS | YES | `completed` | 1x | - | - |
| chromium | `direct-large` | `proxy-kill` | PASS | YES | `completed` | 1.053x | 1274 | - |
| chromium | `hls` | `none` | PASS | YES | `completed` | 1x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `sigkill` | PASS | YES | `completed` | 1.25x | 211 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `close` | PASS | YES | `completed` | 1.25x | 238 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `offline` | PASS | YES | `completed` | 1x | 3 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `proxy-kill` | PASS | YES | `completed` | 1.167x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `drop` | PASS | YES | `completed` | 1.03x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `stall` | PASS | YES | `completed` | 1.031x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `slow` | PASS | YES | `completed` | 1x | 3 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `throttle` | PASS | YES | `completed` | 1x | 2 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `host-respawn` | PASS | YES | `completed` | 1.25x | 1067 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `window-close` | PASS | YES | `completed` | 1x | 1083 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-aes` | `none` | PASS | YES | `completed` | 1x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-aes` | `sigkill` | PASS | YES | `completed` | 1.25x | 219 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-aes` | `close` | PASS | YES | `completed` | 1.25x | 218 | MP4 remux unavailable (Program Association Table must link to a Program Map Table.); saved |
| chromium | `hls-aes` | `offline` | PASS | YES | `completed` | 1x | 3 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-aes` | `proxy-kill` | PASS | YES | `completed` | 1.167x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-aes` | `drop` | PASS | YES | `completed` | 1.032x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-aes` | `stall` | PASS | YES | `completed` | 1.031x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-aes` | `slow` | PASS | YES | `completed` | 1x | 2 | MP4 remux unavailable (Only files with a single program are supported.); saved raw .ts str |
| chromium | `hls-aes` | `throttle` | PASS | YES | `completed` | 1x | 3 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-aes` | `host-respawn` | PASS | YES | `completed` | 1.25x | 1066 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-aes` | `window-close` | PASS | YES | `completed` | 1x | 1086 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `dash-template` | `none` | PASS | YES | `completed` | 2x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `dash-template` | `sigkill` | PASS | YES | `completed` | 2.25x | 214 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `dash-template` | `close` | PASS | YES | `completed` | 2.25x | 219 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `dash-template` | `offline` | PASS | YES | `completed` | 2x | 6 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `dash-template` | `proxy-kill` | PASS | YES | `completed` | 2.084x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `dash-template` | `drop` | PASS | YES | `completed` | 2.105x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `dash-template` | `stall` | PASS | YES | `completed` | 2.083x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `dash-template` | `slow` | PASS | YES | `completed` | 2x | 4 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `dash-template` | `throttle` | PASS | YES | `completed` | 2x | 2 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `dash-template` | `host-respawn` | PASS | YES | `completed` | 2.333x | 1070 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `dash-template` | `window-close` | PASS | YES | `completed` | 2x | 1083 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `split` | `none` | PASS | YES | `completed` | 1.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `split` | `sigkill` | PASS | YES | `completed` | 2.194x | 215 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `split` | `close` | PASS | YES | `completed` | 2.194x | 227 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `split` | `drop` | FAIL | NO FILE | `error` | 0x | - | split:expect_video_track_fallback; Track probe failed with HTTP 502 |
| chromium | `split` | `offline` | PASS | YES | `completed` | 1.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `split` | `host-respawn` | PASS | YES | `completed` | 2.333x | 1073 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `direct` | `none` | PASS | YES | `completed` | 1x | - | - |
| firefox | `direct` | `sigkill` | PASS | YES | `completed` | 2x | - | - |
| firefox | `direct` | `close` | PASS | YES | `completed` | 2x | 1310 | - |
| firefox | `direct` | `window-close` | PASS | YES | `completed` | 2x | 1635 | - |
| firefox | `direct` | `host-respawn` | PASS | YES | `completed` | 2x | 1640 | - |
| firefox | `direct` | `offline` | PASS | YES | `completed` | 1x | - | - |
| firefox | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.063x | 1061 | - |
| firefox | `direct` | `drop` | PASS | YES | `completed` | 1.333x | - | - |
| firefox | `direct` | `stall` | PASS | YES | `completed` | 1.3x | - | - |
| firefox | `direct` | `slow` | PASS | YES | `completed` | 1x | 5 | - |
| firefox | `direct` | `throttle` | PASS | YES | `completed` | 1x | 2 | - |
| firefox | `direct` | `http-503` | PASS | YES | `completed` | 1x | 2 | - |
| firefox | `direct` | `expire` | PASS | YES | `completed` | 1.063x | - | expireTtlMs=20000; - |
| firefox | `direct` | `etag-change` | PASS | YES | `completed` | 1.438x | 3 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct-large` | `none` | PASS | YES | `completed` | 1x | - | - |
| firefox | `direct-large` | `sigkill` | PASS | YES | `completed` | 1.333x | 2314 | - |
| firefox | `direct-large` | `close` | PASS | YES | `completed` | 1.333x | 1329 | - |
| firefox | `direct-large` | `drop` | PASS | YES | `completed` | 1.083x | - | - |
| firefox | `direct-large` | `stall` | PASS | YES | `completed` | 1.083x | - | - |
| firefox | `direct-large` | `offline` | PASS | YES | `completed` | 1x | 287 | - |
| firefox | `direct-large` | `proxy-kill` | PASS | YES | `completed` | 1.013x | 1058 | - |
| firefox | `hls` | `none` | PASS | YES | `completed` | 1x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `sigkill` | PASS | YES | `completed` | 1.251x | 2271 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `close` | PASS | YES | `completed` | 1.251x | 1327 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `offline` | PASS | YES | `completed` | 1x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `proxy-kill` | PASS | YES | `completed` | 1.167x | 1078 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `drop` | PASS | YES | `completed` | 1.032x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `stall` | PASS | YES | `completed` | 1.031x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `slow` | PASS | YES | `completed` | 1x | 5 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `throttle` | PASS | YES | `completed` | 1x | 4 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `host-respawn` | PASS | YES | `completed` | 1.251x | 1645 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `window-close` | PASS | YES | `completed` | 1.251x | 1645 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `none` | PASS | YES | `completed` | 1x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `sigkill` | PASS | YES | `completed` | 1.251x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `close` | PASS | YES | `completed` | 1.251x | 1308 | MP4 remux unavailable (Program Association Table must link to a Program Map Table.); saved |
| firefox | `hls-aes` | `offline` | PASS | YES | `completed` | 1.25x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `proxy-kill` | PASS | YES | `completed` | 1.167x | 1077 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `drop` | PASS | YES | `completed` | 1.014x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `stall` | PASS | YES | `completed` | 1.031x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `slow` | PASS | YES | `completed` | 1x | 14 | MP4 remux unavailable (Only files with a single program are supported.); saved raw .ts str |
| firefox | `hls-aes` | `throttle` | PASS | YES | `completed` | 1x | 19 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `host-respawn` | PASS | YES | `completed` | 1.251x | 1640 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `window-close` | PASS | YES | `completed` | 1.251x | 1635 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `dash-template` | `none` | PASS | YES | `completed` | 2.001x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `sigkill` | PASS | YES | `completed` | 2.334x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `close` | PASS | YES | `completed` | 2.334x | 1338 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `offline` | PASS | YES | `completed` | 2.001x | 9 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `proxy-kill` | PASS | YES | `completed` | 2.084x | 1025 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `drop` | PASS | YES | `completed` | 2.075x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `stall` | PASS | YES | `completed` | 2.083x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `slow` | PASS | YES | `completed` | 2.001x | 12 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `throttle` | PASS | YES | `completed` | 2.001x | 12 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `host-respawn` | PASS | YES | `completed` | 2.334x | 1641 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `window-close` | PASS | YES | `completed` | 2.334x | 1636 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `split` | `none` | PASS | YES | `completed` | 1.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `split` | `sigkill` | PASS | YES | `completed` | 2.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `split` | `close` | PASS | YES | `completed` | 2.333x | 1313 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `split` | `drop` | FAIL | NO FILE | `error` | 0x | - | split:expect_video_track_fallback; Track probe failed with HTTP 502 |
| firefox | `split` | `offline` | PASS | YES | `completed` | 1.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `split` | `host-respawn` | PASS | YES | `completed` | 2.333x | 1645 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
