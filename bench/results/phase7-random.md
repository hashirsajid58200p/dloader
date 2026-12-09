# Chaos Benchmark Results

- **Generated:** 2026-12-09T07:20:53.497Z
- **Version:** `0.1.0`
- **Matrix:** `randomized`
- **Browsers:** chromium, firefox
- **Download Types:** `direct,direct-large,hls,hls-aes,dash-template,split` (default 3.0 MB)
- **Total Runs:** 400 | **Passed:** 400 (100%) | **SHA-256 Exact Match:** 359/400
- **Avg / Max Overhead:** 1.383x / 2.667x
- **Avg / Max Resume:** 659 ms / 2358 ms
- **Silent Corruption:** 0

## Baseline Comparison

| Suite | Runs | Passed | Pass Rate |
| :--- | ---: | ---: | ---: |
| Baseline (Phase 0) | 40 | 17 | 42.5% |
| This run | 400 | 400 | 100% |
| Delta | | | +57.5 pp |

## By Fault Class

| Class | Runs | Passed | Pass Rate |
| :--- | ---: | ---: | ---: |
| crash | 100 | 100 | 100% |
| network | 100 | 100 | 100% |
| server | 100 | 100 | 100% |
| constraint | 100 | 100 | 100% |

| Browser | Type | Fault | Pass | SHA-256 Match | Final State | Overhead | Resume (ms) | Error / Notes |
| :--- | :--- | :--- | :---: | :---: | :--- | :---: | :---: | :--- |
| chromium | `hls` | `sigkill` | PASS | YES | `completed` | 1.25x | 220 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `dash-template` | `close` | PASS | YES | `completed` | 2.25x | 219 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `hls` | `sigkill` | PASS | YES | `completed` | 1.25x | 221 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct` | `host-respawn` | PASS | YES | `completed` | 2x | 1650 | - |
| chromium | `direct` | `sigkill` | PASS | YES | `completed` | 2.667x | 220 | - |
| firefox | `direct-large` | `sigkill` | PASS | YES | `completed` | 1.5x | 2286 | - |
| chromium | `direct-large` | `host-respawn` | PASS | YES | `completed` | 1.875x | 1066 | - |
| chromium | `direct-large` | `close` | PASS | YES | `completed` | 1.75x | 219 | - |
| chromium | `direct` | `host-respawn` | PASS | YES | `completed` | 2.667x | 1065 | - |
| chromium | `direct-large` | `sigkill` | PASS | YES | `completed` | 1.875x | 234 | - |
| chromium | `direct` | `close` | PASS | YES | `completed` | 2.667x | 221 | - |
| chromium | `direct` | `sigkill` | PASS | YES | `completed` | 2.667x | 219 | - |
| chromium | `hls-aes` | `close` | PASS | YES | `completed` | 1.25x | 222 | MP4 remux unavailable (Program Association Table must link to a Program Map Table.); saved |
| chromium | `hls` | `host-respawn` | PASS | YES | `completed` | 1.25x | 1067 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `dash-template` | `close` | PASS | YES | `completed` | 2.334x | 1323 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `hls-aes` | `window-close` | PASS | YES | `completed` | 1.251x | 1651 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct` | `sigkill` | PASS | YES | `completed` | 2x | - | - |
| chromium | `hls` | `sigkill` | PASS | YES | `completed` | 1.25x | 223 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct` | `sigkill` | PASS | YES | `completed` | 2x | - | - |
| chromium | `dash-template` | `window-close` | PASS | YES | `completed` | 2x | 1085 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `direct` | `host-respawn` | PASS | YES | `completed` | 2.667x | 1069 | - |
| chromium | `direct` | `host-respawn` | PASS | YES | `completed` | 2.667x | 1067 | - |
| firefox | `direct-large` | `host-respawn` | PASS | YES | `completed` | 1.5x | 1681 | - |
| firefox | `dash-template` | `sigkill` | PASS | YES | `completed` | 2.334x | 2001 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `hls` | `sigkill` | PASS | YES | `completed` | 1.25x | 219 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `direct` | `close` | PASS | YES | `completed` | 2.667x | 220 | - |
| chromium | `hls` | `window-close` | PASS | YES | `completed` | 1x | 1087 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `dash-template` | `sigkill` | PASS | YES | `completed` | 2.25x | 212 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `hls` | `sigkill` | PASS | YES | `completed` | 1.251x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `direct-large` | `sigkill` | PASS | YES | `completed` | 1.875x | 224 | - |
| chromium | `split` | `close` | PASS | YES | `completed` | 2.194x | 236 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `dash-template` | `host-respawn` | PASS | YES | `completed` | 2.333x | 1068 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `direct` | `host-respawn` | PASS | YES | `completed` | 2.667x | 1069 | - |
| firefox | `direct` | `window-close` | PASS | YES | `completed` | 2x | 1637 | - |
| firefox | `dash-template` | `sigkill` | PASS | YES | `completed` | 2.334x | 1936 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `dash-template` | `sigkill` | PASS | YES | `completed` | 2.25x | 221 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `hls-aes` | `host-respawn` | PASS | YES | `completed` | 1.25x | 1068 | MP4 remux unavailable (Only files with a single program are supported.); saved raw .ts str |
| firefox | `hls-aes` | `close` | PASS | YES | `completed` | 1.251x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct-large` | `host-respawn` | PASS | YES | `completed` | 1.5x | 1670 | - |
| chromium | `direct` | `host-respawn` | PASS | YES | `completed` | 2.667x | 1068 | - |
| firefox | `hls` | `close` | PASS | YES | `completed` | 1.251x | 1360 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `sigkill` | PASS | YES | `completed` | 1.251x | 2326 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct` | `sigkill` | PASS | YES | `completed` | 2x | - | - |
| chromium | `hls` | `sigkill` | PASS | YES | `completed` | 1.25x | 214 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct` | `close` | PASS | YES | `completed` | 2x | - | - |
| firefox | `direct` | `close` | PASS | YES | `completed` | 2x | 1363 | - |
| firefox | `dash-template` | `host-respawn` | PASS | YES | `completed` | 2.334x | 1639 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `hls` | `close` | PASS | YES | `completed` | 1.25x | 248 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `direct` | `window-close` | PASS | YES | `completed` | 1x | 1086 | - |
| firefox | `dash-template` | `host-respawn` | PASS | YES | `completed` | 2.334x | 1637 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `hls` | `close` | PASS | YES | `completed` | 1.25x | 224 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `direct` | `window-close` | PASS | YES | `completed` | 1x | 1098 | - |
| chromium | `direct` | `sigkill` | PASS | YES | `completed` | 2.667x | 277 | - |
| chromium | `direct` | `sigkill` | PASS | YES | `completed` | 2.667x | 262 | - |
| firefox | `hls-aes` | `close` | PASS | YES | `completed` | 1.251x | 1305 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `close` | PASS | YES | `completed` | 1.251x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `split` | `host-respawn` | PASS | YES | `completed` | 2.333x | 1067 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `direct` | `sigkill` | PASS | YES | `completed` | 2.667x | 212 | - |
| chromium | `direct-large` | `sigkill` | PASS | YES | `completed` | 1.875x | 227 | - |
| chromium | `hls-aes` | `window-close` | PASS | YES | `completed` | 1x | 1089 | MP4 remux unavailable (Program Association Table must link to a Program Map Table.); saved |
| firefox | `direct` | `window-close` | PASS | YES | `completed` | 2x | 1634 | - |
| chromium | `direct` | `close` | PASS | YES | `completed` | 2.667x | 216 | - |
| firefox | `direct-large` | `sigkill` | PASS | YES | `completed` | 1.5x | 2308 | - |
| chromium | `direct-large` | `host-respawn` | PASS | YES | `completed` | 1.875x | 1065 | - |
| chromium | `hls` | `close` | PASS | YES | `completed` | 1.25x | 226 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct` | `window-close` | PASS | YES | `completed` | 2x | 1644 | - |
| chromium | `split` | `window-close` | PASS | YES | `completed` | 1.333x | 1087 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `hls-aes` | `close` | PASS | YES | `completed` | 1.25x | 226 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `dash-template` | `sigkill` | PASS | YES | `completed` | 2.334x | 2358 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `split` | `host-respawn` | PASS | YES | `completed` | 2.333x | 1637 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `direct-large` | `close` | PASS | YES | `completed` | 1.5x | 1294 | - |
| firefox | `split` | `close` | PASS | YES | `completed` | 2.333x | 1392 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `direct` | `host-respawn` | PASS | YES | `completed` | 2x | 1635 | - |
| chromium | `dash-template` | `sigkill` | PASS | YES | `completed` | 2.25x | 228 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `direct` | `host-respawn` | PASS | YES | `completed` | 2x | 1636 | - |
| firefox | `direct` | `window-close` | PASS | YES | `completed` | 2x | 1690 | - |
| chromium | `direct` | `sigkill` | PASS | YES | `completed` | 2.667x | 235 | - |
| firefox | `direct` | `window-close` | PASS | YES | `completed` | 2x | 1642 | - |
| firefox | `direct-large` | `window-close` | PASS | YES | `completed` | 1.5x | 1674 | - |
| chromium | `direct-large` | `close` | PASS | YES | `completed` | 1.875x | 235 | - |
| chromium | `direct-large` | `window-close` | PASS | YES | `completed` | 1x | 1093 | - |
| firefox | `direct` | `sigkill` | PASS | YES | `completed` | 2x | 1945 | - |
| firefox | `hls` | `host-respawn` | PASS | YES | `completed` | 1.251x | 1637 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `direct` | `host-respawn` | PASS | YES | `completed` | 2.667x | 1066 | - |
| firefox | `direct` | `close` | PASS | YES | `completed` | 2x | - | - |
| firefox | `direct` | `close` | PASS | YES | `completed` | 2x | 1326 | - |
| firefox | `direct` | `window-close` | PASS | YES | `completed` | 2x | 1637 | - |
| chromium | `direct` | `sigkill` | PASS | YES | `completed` | 2.667x | 221 | - |
| firefox | `split` | `window-close` | PASS | YES | `completed` | 2.333x | 1641 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `direct-large` | `window-close` | PASS | YES | `completed` | 1.5x | 1675 | - |
| firefox | `split` | `host-respawn` | PASS | YES | `completed` | 2.333x | 1641 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `direct` | `close` | PASS | YES | `completed` | 2.667x | 216 | - |
| chromium | `dash-template` | `close` | PASS | YES | `completed` | 2.25x | 225 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `hls-aes` | `sigkill` | PASS | YES | `completed` | 1.251x | 2335 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `sigkill` | PASS | YES | `completed` | 1.251x | 2300 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `window-close` | PASS | YES | `completed` | 1.251x | 1635 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `sigkill` | PASS | YES | `completed` | 1.251x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `dash-template` | `window-close` | PASS | YES | `completed` | 2.334x | 1638 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `direct` | `host-respawn` | PASS | YES | `completed` | 2x | 1644 | - |
| chromium | `hls-aes` | `window-close` | PASS | YES | `completed` | 1x | 1087 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `offline` | PASS | YES | `completed` | 1x | 3 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct` | `drop` | PASS | YES | `completed` | 1.333x | - | - |
| firefox | `direct` | `drop` | PASS | YES | `completed` | 1.333x | - | - |
| firefox | `hls` | `drop` | PASS | YES | `completed` | 1.016x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct-large` | `drop` | PASS | YES | `completed` | 1.125x | - | - |
| firefox | `dash-template` | `proxy-kill` | PASS | YES | `completed` | 2.084x | 1027 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `direct-large` | `proxy-kill` | PASS | YES | `completed` | 1.055x | 1016 | - |
| chromium | `direct` | `drop` | PASS | YES | `completed` | 1.333x | - | - |
| chromium | `dash-template` | `proxy-kill` | PASS | YES | `completed` | 2.084x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `direct` | `drop` | PASS | YES | `completed` | 1.333x | - | - |
| chromium | `dash-template` | `offline` | PASS | YES | `completed` | 2x | 3 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `hls-aes` | `proxy-kill` | PASS | YES | `completed` | 1.167x | 1062 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `split` | `drop` | PASS | YES | `completed` | 1.333x | 10 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `direct-large` | `proxy-kill` | PASS | YES | `completed` | 1.016x | 1081 | - |
| firefox | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.063x | 1019 | - |
| firefox | `dash-template` | `drop` | PASS | YES | `completed` | 2.061x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `hls` | `proxy-kill` | PASS | YES | `completed` | 1.167x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-aes` | `offline` | PASS | YES | `completed` | 1x | 4 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `split` | `offline` | PASS | YES | `completed` | 1.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.063x | - | - |
| chromium | `direct-large` | `offline` | PASS | YES | `completed` | 1x | - | - |
| firefox | `direct` | `offline` | PASS | YES | `completed` | 1x | - | - |
| firefox | `hls` | `drop` | PASS | YES | `completed` | 1.018x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.063x | 1033 | - |
| firefox | `direct` | `drop` | PASS | YES | `completed` | 1.333x | - | - |
| chromium | `dash-template` | `offline` | PASS | YES | `completed` | 2x | 2 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `offline` | PASS | YES | `completed` | 2.001x | 4 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `direct` | `drop` | PASS | YES | `completed` | 1.333x | - | - |
| firefox | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.063x | 1017 | - |
| chromium | `split` | `proxy-kill` | PASS | YES | `completed` | 1.408x | 1016 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.063x | - | - |
| chromium | `dash-template` | `proxy-kill` | PASS | YES | `completed` | 2.084x | 1015 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `offline` | PASS | YES | `completed` | 2.001x | 3 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `drop` | PASS | YES | `completed` | 2.072x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `dash-template` | `drop` | PASS | YES | `completed` | 2.044x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `hls` | `offline` | PASS | YES | `completed` | 1x | 3 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.063x | - | - |
| chromium | `direct` | `offline` | PASS | YES | `completed` | 1x | - | - |
| chromium | `split` | `offline` | PASS | YES | `completed` | 1.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `hls-aes` | `proxy-kill` | PASS | YES | `completed` | 1.167x | 1023 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `dash-template` | `proxy-kill` | PASS | YES | `completed` | 2.084x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `hls` | `proxy-kill` | PASS | YES | `completed` | 1.167x | 1022 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `split` | `offline` | PASS | YES | `completed` | 1.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `direct` | `drop` | PASS | YES | `completed` | 1.333x | - | - |
| firefox | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.063x | - | - |
| firefox | `direct-large` | `offline` | PASS | YES | `completed` | 1x | 529 | - |
| firefox | `hls-aes` | `drop` | PASS | YES | `completed` | 1.015x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.063x | 1019 | - |
| firefox | `dash-template` | `offline` | PASS | YES | `completed` | 2.001x | 5 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `hls` | `drop` | PASS | YES | `completed` | 1.017x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `offline` | PASS | YES | `completed` | 1x | 3 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `drop` | PASS | YES | `completed` | 1.041x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `proxy-kill` | PASS | YES | `completed` | 1.167x | 1022 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `split` | `offline` | PASS | YES | `completed` | 1.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `hls` | `offline` | PASS | YES | `completed` | 1x | 4 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-aes` | `drop` | PASS | YES | `completed` | 1.024x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `proxy-kill` | PASS | YES | `completed` | 1.167x | 1066 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `offline` | PASS | YES | `completed` | 1x | 4 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `dash-template` | `offline` | PASS | YES | `completed` | 2.001x | 9 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `hls` | `proxy-kill` | PASS | YES | `completed` | 1.167x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct` | `drop` | PASS | YES | `completed` | 1.333x | - | - |
| firefox | `hls-aes` | `proxy-kill` | PASS | YES | `completed` | 1.167x | 1031 | MP4 remux unavailable (Program Association Table must link to a Program Map Table.); saved |
| chromium | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.063x | - | - |
| chromium | `split` | `offline` | PASS | YES | `completed` | 1.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `split` | `offline` | PASS | YES | `completed` | 1.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `hls` | `drop` | PASS | YES | `completed` | 1.042x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.063x | 1025 | - |
| firefox | `direct` | `offline` | PASS | YES | `completed` | 1x | - | - |
| firefox | `split` | `offline` | PASS | YES | `completed` | 1.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.063x | - | - |
| firefox | `hls-aes` | `drop` | PASS | YES | `completed` | 1.042x | - | MP4 remux unavailable (Program Association Table must link to a Program Map Table.); saved |
| chromium | `direct-large` | `offline` | PASS | YES | `completed` | 1x | - | - |
| chromium | `direct` | `offline` | PASS | YES | `completed` | 1x | - | - |
| chromium | `hls-aes` | `drop` | PASS | YES | `completed` | 1.032x | - | MP4 remux unavailable (Only files with a single program are supported.); saved raw .ts str |
| chromium | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.063x | - | - |
| chromium | `split` | `offline` | PASS | YES | `completed` | 1.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `direct-large` | `proxy-kill` | PASS | YES | `completed` | 1.055x | 1016 | - |
| firefox | `hls` | `offline` | PASS | YES | `completed` | 1x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `split` | `proxy-kill` | PASS | YES | `completed` | 1.408x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `split` | `drop` | PASS | YES | `completed` | 1.333x | 2 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `direct` | `offline` | PASS | YES | `completed` | 1x | - | - |
| chromium | `direct-large` | `proxy-kill` | PASS | YES | `completed` | 1.055x | 1016 | - |
| firefox | `direct` | `offline` | PASS | YES | `completed` | 1x | - | - |
| chromium | `hls` | `proxy-kill` | PASS | YES | `completed` | 1.167x | 1015 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `proxy-kill` | PASS | YES | `completed` | 1.167x | 1113 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct-large` | `proxy-kill` | PASS | YES | `completed` | 1.016x | 1050 | - |
| firefox | `direct` | `drop` | PASS | YES | `completed` | 1.333x | - | - |
| chromium | `direct` | `proxy-kill` | PASS | YES | `completed` | 1.063x | 1015 | - |
| chromium | `dash-template` | `drop` | PASS | YES | `completed` | 2.066x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `hls-aes` | `offline` | PASS | YES | `completed` | 1x | 3 | MP4 remux unavailable (Only files with a single program are supported.); saved raw .ts str |
| firefox | `direct-large` | `drop` | PASS | YES | `completed` | 1.125x | - | - |
| firefox | `hls-aes` | `drop` | PASS | YES | `completed` | 1.036x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `direct` | `offline` | PASS | YES | `completed` | 1x | - | - |
| firefox | `hls-aes` | `offline` | PASS | YES | `completed` | 1.25x | 521 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `drop` | PASS | YES | `completed` | 1.043x | - | MP4 remux unavailable (Only files with a single program are supported.); saved raw .ts str |
| chromium | `direct-large` | `proxy-kill` | PASS | YES | `completed` | 1.055x | 1022 | - |
| chromium | `split` | `offline` | PASS | YES | `completed` | 1.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `direct` | `offline` | PASS | YES | `completed` | 1x | - | - |
| firefox | `direct-large` | `proxy-kill` | PASS | YES | `completed` | 1.016x | 1057 | - |
| firefox | `direct-large` | `drop` | PASS | YES | `completed` | 1.125x | - | - |
| firefox | `direct` | `etag-change` | PASS | YES | `completed` | 2.125x | 1272 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| firefox | `direct` | `stall` | PASS | YES | `completed` | 1.3x | - | - |
| firefox | `direct` | `etag-change` | PASS | YES | `completed` | 1.438x | 4 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| chromium | `dash-template` | `stall` | PASS | YES | `completed` | 2.083x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `direct` | `http-503` | PASS | YES | `completed` | 1x | 2 | - |
| chromium | `direct` | `stall` | PASS | YES | `completed` | 1.3x | - | - |
| firefox | `split` | `stall` | PASS | YES | `completed` | 1.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `direct` | `throttle` | PASS | YES | `completed` | 1x | 4 | - |
| firefox | `direct` | `http-503` | PASS | YES | `completed` | 1x | 3 | - |
| chromium | `split` | `slow` | PASS | YES | `completed` | 1.333x | 4 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `direct` | `throttle` | PASS | YES | `completed` | 1x | 3 | - |
| chromium | `direct-large` | `throttle` | PASS | YES | `completed` | 1x | 3 | - |
| firefox | `direct` | `expire` | PASS | YES | `completed` | 1.063x | - | expireTtlMs=20000; - |
| chromium | `direct` | `expire` | PASS | YES | `completed` | 1.063x | - | expireTtlMs=8000; - |
| firefox | `direct` | `etag-change` | PASS | YES | `completed` | 2.188x | 1314 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| firefox | `direct` | `http-503` | PASS | YES | `completed` | 1x | 3 | - |
| firefox | `direct` | `etag-change` | PASS | YES | `completed` | 1.438x | 4 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| chromium | `dash-template` | `throttle` | PASS | YES | `completed` | 2x | 5 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `direct` | `expire` | PASS | YES | `completed` | 1.063x | - | expireTtlMs=20000; - |
| firefox | `direct-large` | `stall` | PASS | YES | `completed` | 1.125x | - | - |
| firefox | `direct-large` | `stall` | PASS | YES | `completed` | 1.125x | - | - |
| chromium | `direct-large` | `throttle` | PASS | YES | `completed` | 1x | 4 | - |
| firefox | `direct` | `http-503` | PASS | YES | `completed` | 1x | 3 | - |
| firefox | `hls-aes` | `slow` | PASS | YES | `completed` | 1x | 19 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `direct` | `http-503` | PASS | YES | `completed` | 1x | 3 | - |
| chromium | `direct` | `stall` | PASS | YES | `completed` | 1.3x | - | - |
| chromium | `direct-large` | `stall` | PASS | YES | `completed` | 1.125x | - | - |
| chromium | `direct` | `slow` | PASS | YES | `completed` | 1x | 3 | - |
| firefox | `hls` | `slow` | PASS | YES | `completed` | 1x | 6 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct-large` | `expire` | PASS | YES | `completed` | 1.016x | 766 | expireTtlMs=20000; - |
| chromium | `direct` | `http-503` | PASS | YES | `completed` | 1x | 4 | - |
| chromium | `direct` | `http-503` | PASS | YES | `completed` | 1x | 8 | - |
| chromium | `direct` | `etag-change` | PASS | YES | `completed` | 2.125x | 1269 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| firefox | `direct-large` | `slow` | PASS | YES | `completed` | 1x | 6 | - |
| chromium | `direct` | `http-503` | PASS | YES | `completed` | 1x | 4 | - |
| firefox | `direct` | `expire` | PASS | YES | `completed` | 1.063x | - | expireTtlMs=20000; - |
| chromium | `direct` | `http-503` | PASS | YES | `completed` | 1x | 3 | - |
| chromium | `direct-large` | `etag-change` | PASS | YES | `completed` | 2.07x | 1267 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| firefox | `hls` | `stall` | PASS | YES | `completed` | 1.031x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `direct` | `throttle` | PASS | YES | `completed` | 1x | 4 | - |
| chromium | `direct-large` | `slow` | PASS | YES | `completed` | 1x | 3 | - |
| chromium | `hls-aes` | `throttle` | PASS | YES | `completed` | 1x | 2 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct` | `slow` | PASS | YES | `completed` | 1x | 5 | - |
| firefox | `direct` | `etag-change` | PASS | YES | `completed` | 1.438x | 4 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| chromium | `direct` | `etag-change` | PASS | YES | `completed` | 1.438x | 3 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| firefox | `dash-template` | `throttle` | PASS | YES | `completed` | 2.001x | 16 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `direct` | `expire` | PASS | YES | `completed` | 1.063x | - | expireTtlMs=20000; - |
| chromium | `direct` | `etag-change` | PASS | YES | `completed` | 1.438x | 3 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| firefox | `direct` | `etag-change` | PASS | YES | `completed` | 1.438x | 4 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| chromium | `hls` | `throttle` | PASS | YES | `completed` | 1x | 2 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct` | `etag-change` | PASS | YES | `completed` | 1.438x | 3 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| chromium | `direct-large` | `etag-change` | PASS | YES | `completed` | 2.07x | 1269 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| chromium | `direct-large` | `slow` | PASS | YES | `completed` | 1x | 2 | - |
| firefox | `hls-aes` | `throttle` | PASS | YES | `completed` | 1x | 18 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `slow` | PASS | YES | `completed` | 1x | 4 | MP4 remux unavailable (Program Association Table must link to a Program Map Table.); saved |
| chromium | `direct` | `expire` | PASS | YES | `completed` | 1.063x | - | expireTtlMs=8000; - |
| chromium | `split` | `stall` | PASS | YES | `completed` | 1.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `direct` | `expire` | PASS | YES | `completed` | 1.063x | - | expireTtlMs=8000; - |
| chromium | `hls` | `slow` | PASS | YES | `completed` | 1x | 2 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `throttle` | PASS | YES | `completed` | 1x | 16 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `direct` | `expire` | PASS | YES | `completed` | 1.063x | - | expireTtlMs=8000; - |
| firefox | `direct` | `http-503` | PASS | YES | `completed` | 1x | 3 | - |
| firefox | `direct` | `stall` | PASS | YES | `completed` | 1.3x | - | - |
| chromium | `direct-large` | `http-503` | PASS | YES | `completed` | 1x | 3 | - |
| chromium | `split` | `stall` | PASS | YES | `completed` | 1.333x | - | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `hls-aes` | `stall` | PASS | YES | `completed` | 1.031x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-aes` | `stall` | PASS | YES | `completed` | 1.031x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `slow` | PASS | YES | `completed` | 1x | 12 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `direct-large` | `etag-change` | PASS | YES | `completed` | 1.307x | 4 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| firefox | `hls` | `slow` | PASS | YES | `completed` | 1x | 6 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `dash-template` | `stall` | PASS | YES | `completed` | 2.083x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `stall` | PASS | YES | `completed` | 2.083x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `split` | `throttle` | PASS | YES | `completed` | 1.333x | 2 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| firefox | `direct` | `slow` | PASS | YES | `completed` | 1x | 4 | - |
| chromium | `hls-aes` | `stall` | PASS | YES | `completed` | 1.031x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `split` | `throttle` | PASS | YES | `completed` | 1.333x | 3 | split:expect_video_track_fallback; Remux unavailable (Input has an unsupported or unrecogn |
| chromium | `direct` | `etag-change` | PASS | YES | `completed` | 2.125x | 1268 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| firefox | `direct` | `http-503` | PASS | YES | `completed` | 1x | 2 | - |
| firefox | `direct` | `etag-change` | PASS | YES | `completed` | 2.125x | 1269 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| firefox | `hls-aes` | `throttle` | PASS | YES | `completed` | 1x | 14 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `direct` | `throttle` | PASS | YES | `completed` | 1x | 3 | - |
| firefox | `direct-large` | `slow` | PASS | YES | `completed` | 1x | 6 | - |
| firefox | `direct` | `etag-change` | PASS | YES | `completed` | 1.438x | 3 | restarted:validator_changed; Server file changed (ETag mismatch) — restarted download from |
| firefox | `direct` | `expire` | PASS | YES | `completed` | 1.063x | - | expireTtlMs=20000; - |
| chromium | `direct` | `slow` | PASS | YES | `completed` | 1x | 3 | - |
| firefox | `direct` | `http-503` | PASS | YES | `completed` | 1x | 3 | - |
| chromium | `direct-large` | `stall` | PASS | YES | `completed` | 1.125x | - | - |
| chromium | `direct-large` | `expire` | PASS | YES | `completed` | 1.055x | - | expireTtlMs=8000; - |
| chromium | `hls` | `throttle` | PASS | YES | `completed` | 1x | 2 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `direct` | `expire` | PASS | YES | `completed` | 1.063x | - | expireTtlMs=20000; - |
| chromium | `direct-large` | `throttle` | PASS | YES | `completed` | 1x | 5 | - |
| firefox | `dash-template` | `throttle` | PASS | YES | `completed` | 2.001x | 15 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `direct` | `http-503` | PASS | YES | `completed` | 1x | 3 | - |
| firefox | `direct-large` | `stall` | PASS | YES | `completed` | 1.125x | - | - |
| firefox | `direct-large` | `throttle` | PASS | YES | `completed` | 1x | 2 | - |
| chromium | `direct-large` | `http-503` | PASS | YES | `completed` | 1x | 3 | - |
| firefox | `direct` | `expire` | PASS | YES | `completed` | 1.063x | - | expireTtlMs=20000; - |
| chromium | `direct` | `http-503` | PASS | YES | `completed` | 1x | 2 | - |
| chromium | `direct-large` | `http-503` | PASS | YES | `completed` | 1x | 3 | - |
| firefox | `dash-template` | `stall` | PASS | YES | `completed` | 2.083x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct-large` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct-large` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct-large` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct-large` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct-large` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 50331648 bytes, only 10485760 bytes  |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct-large` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 50331648 bytes, only 10485760 bytes  |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct-large` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 50331648 bytes, only 10485760 bytes  |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct-large` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 50331648 bytes, only 10485760 bytes  |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct-large` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 50331648 bytes, only 10485760 bytes  |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct-large` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `disk-quota` | PASS | NO FILE | `error` | 0x | - | typed quota failure; Insufficient storage space: need 19922944 bytes, only 10485760 bytes  |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | resumable=false reported honestly; - |
