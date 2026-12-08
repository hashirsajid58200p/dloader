# Chaos Benchmark Results

- **Generated:** 2026-12-08T16:40:53.078Z
- **Version:** `0.1.0`
- **Browsers:** chromium, firefox
- **Download Types:** `hls,hls-aes,hls-fmp4,hls-byterange,dash-template` (6.0 MB)
- **Total Runs:** 40 | **Passed:** 40 (100%) | **SHA-256 Exact Match:** 40/40

| Browser | Type | Fault | Pass | SHA-256 Match | Final State | Overhead | Resume (ms) | Error / Notes |
| :--- | :--- | :--- | :---: | :---: | :--- | :---: | :---: | :--- |
| chromium | `hls` | `none` | PASS | YES | `completed` | 1x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `sigkill` | PASS | YES | `completed` | 1.25x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `close` | PASS | YES | `completed` | 1.25x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `offline` | PASS | YES | `completed` | 1x | 4 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `proxy-kill` | PASS | YES | `completed` | 1.167x | 1016 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `drop` | PASS | YES | `completed` | 1.036x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `stall` | PASS | YES | `completed` | 1.031x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls` | `throttle` | PASS | YES | `completed` | 1x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-aes` | `none` | PASS | YES | `completed` | 1x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-aes` | `sigkill` | PASS | YES | `completed` | 1.25x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-aes` | `close` | PASS | YES | `completed` | 1.25x | - | MP4 remux unavailable (Program Association Table must link to a Program Map Table.); saved |
| chromium | `hls-aes` | `drop` | PASS | YES | `completed` | 1.033x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-fmp4` | `none` | PASS | YES | `completed` | 1x | - | - |
| chromium | `hls-fmp4` | `sigkill` | PASS | YES | `completed` | 1.25x | - | - |
| chromium | `hls-byterange` | `none` | PASS | YES | `completed` | 1x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `hls-byterange` | `drop` | PASS | YES | `completed` | 1.03x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| chromium | `dash-template` | `none` | PASS | YES | `completed` | 2x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `dash-template` | `sigkill` | PASS | YES | `completed` | 2.25x | 508 | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `dash-template` | `drop` | PASS | YES | `completed` | 2.083x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| chromium | `dash-template` | `stall` | PASS | YES | `completed` | 2.083x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `hls` | `none` | PASS | YES | `completed` | 1x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `sigkill` | PASS | YES | `completed` | 1.25x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `close` | PASS | YES | `completed` | 1.25x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `offline` | PASS | YES | `completed` | 1x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `proxy-kill` | PASS | YES | `completed` | 1.167x | 1292 | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `drop` | PASS | YES | `completed` | 1.039x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `stall` | PASS | YES | `completed` | 1.031x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls` | `throttle` | PASS | YES | `completed` | 1x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `none` | PASS | YES | `completed` | 1x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `sigkill` | PASS | YES | `completed` | 1.25x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-aes` | `close` | PASS | YES | `completed` | 1.25x | 1851 | MP4 remux unavailable (Program Association Table must link to a Program Map Table.); saved |
| firefox | `hls-aes` | `drop` | PASS | YES | `completed` | 1.027x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-fmp4` | `none` | PASS | YES | `completed` | 1x | - | - |
| firefox | `hls-fmp4` | `sigkill` | PASS | YES | `completed` | 1.25x | - | - |
| firefox | `hls-byterange` | `none` | PASS | YES | `completed` | 1.001x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `hls-byterange` | `drop` | PASS | YES | `completed` | 1.031x | - | MP4 remux unavailable (Unsupported codec for MP4 remux); saved raw .ts stream cleanly. |
| firefox | `dash-template` | `none` | PASS | YES | `completed` | 2.001x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `sigkill` | PASS | YES | `completed` | 2.333x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `drop` | PASS | YES | `completed` | 2.08x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
| firefox | `dash-template` | `stall` | PASS | YES | `completed` | 2.083x | - | Remux unavailable ("moof" box encountered with no "moov" box present; this file is likely  |
