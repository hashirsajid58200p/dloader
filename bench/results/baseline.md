# Chaos Benchmark Results

- **Generated:** 2026-12-08T10:46:43.435Z
- **Version:** `0.1.0`
- **Browsers:** chromium, firefox
- **Download Types:** `direct,hls,hls-aes` (5.0 MB)
- **Total Runs:** 40 | **Passed:** 17 (42.5%) | **SHA-256 Exact Match:** 18/40

| Browser | Type | Fault | Pass | SHA-256 Match | Final State | Overhead | Resume (ms) | Error / Notes |
| :--- | :--- | :--- | :---: | :---: | :--- | :---: | :---: | :--- |
| chromium | `direct` | `none` | PASS | YES | `completed` | 1x | - | - |
| chromium | `direct` | `sigkill` | FAIL | NO FILE | `lost_after_restart` | 0.4x | - | Queue state lost across browser restart (chrome.storage.session cleared) |
| chromium | `direct` | `close` | FAIL | NO FILE | `lost_after_restart` | 0.388x | - | Queue state lost across browser restart (chrome.storage.session cleared) |
| chromium | `direct` | `offline` | PASS | YES | `completed` | 1x | 4 | - |
| chromium | `direct` | `proxy-kill` | FAIL | NO FILE | `error` | 1x | - | NETWORK_FAILED |
| chromium | `direct` | `drop` | PASS | YES | `completed` | 1.378x | - | - |
| chromium | `direct` | `stall` | FAIL | NO FILE | `timeout_downloading` | 0.3x | - | Timed out waiting for completion/recovery |
| chromium | `direct` | `expire` | FAIL | NO FILE | `error` | 0.225x | - | NETWORK_FAILED |
| chromium | `direct` | `etag-change` | FAIL | NO FILE | `error` | 0.225x | - | NETWORK_FAILED |
| chromium | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | - |
| chromium | `direct` | `throttle` | FAIL | NO FILE | `timeout_downloading` | 0x | - | Timed out waiting for completion/recovery |
| chromium | `hls` | `none` | PASS | YES | `completed` | 1x | - | - |
| chromium | `hls` | `sigkill` | FAIL | NO FILE | `lost_after_restart` | 0.375x | - | Queue state lost across browser restart (chrome.storage.session cleared) |
| chromium | `hls` | `close` | FAIL | NO FILE | `lost_after_restart` | 0.375x | - | Queue state lost across browser restart (chrome.storage.session cleared) |
| chromium | `hls` | `proxy-kill` | PASS | YES | `completed` | 1.25x | 3 | - |
| chromium | `hls` | `drop` | PASS | YES | `completed` | 1.011x | - | - |
| chromium | `hls` | `stall` | FAIL | NO FILE | `timeout_downloading` | 0.969x | - | Timed out waiting for completion/recovery |
| chromium | `hls-aes` | `none` | PASS | YES | `completed` | 1x | - | - |
| chromium | `hls-aes` | `sigkill` | FAIL | NO FILE | `lost_after_restart` | 0.375x | - | Queue state lost across browser restart (chrome.storage.session cleared) |
| chromium | `hls-aes` | `drop` | PASS | YES | `completed` | 1.041x | - | - |
| firefox | `direct` | `none` | PASS | YES | `completed` | 1x | - | - |
| firefox | `direct` | `sigkill` | FAIL | NO FILE | `lost_after_restart` | 0.775x | - | Queue state lost across browser restart (chrome.storage.session cleared) |
| firefox | `direct` | `close` | FAIL | NO FILE | `lost_after_restart` | 0.725x | - | Queue state lost across browser restart (chrome.storage.session cleared) |
| firefox | `direct` | `offline` | PASS | YES | `completed` | 1x | 9 | - |
| firefox | `direct` | `proxy-kill` | FAIL | YES | `error` | 1x | - | NETWORK_FAILED |
| firefox | `direct` | `drop` | FAIL | NO FILE | `error` | 0.4x | - | NETWORK_FAILED |
| firefox | `direct` | `stall` | FAIL | NO FILE | `timeout_downloading` | 0.3x | - | Timed out waiting for completion/recovery |
| firefox | `direct` | `expire` | FAIL | NO FILE | `error` | 0x | - | SERVER_FORBIDDEN |
| firefox | `direct` | `etag-change` | FAIL | NO FILE | `error` | 0.225x | - | NETWORK_FAILED |
| firefox | `direct` | `no-range` | PASS | YES | `completed` | 1x | - | - |
| firefox | `direct` | `throttle` | FAIL | NO FILE | `error` | 0x | - | SERVER_FAILED |
| firefox | `hls` | `none` | PASS | YES | `completed` | 1x | - | - |
| firefox | `hls` | `sigkill` | FAIL | NO FILE | `lost_after_restart` | 0.5x | - | Queue state lost across browser restart (chrome.storage.session cleared) |
| firefox | `hls` | `close` | FAIL | NO FILE | `lost_after_restart` | 0.5x | - | Queue state lost across browser restart (chrome.storage.session cleared) |
| firefox | `hls` | `proxy-kill` | PASS | YES | `completed` | 1.334x | 4 | - |
| firefox | `hls` | `drop` | PASS | YES | `completed` | 1.033x | - | - |
| firefox | `hls` | `stall` | FAIL | NO FILE | `timeout_downloading` | 0.969x | - | Timed out waiting for completion/recovery |
| firefox | `hls-aes` | `none` | PASS | YES | `completed` | 1x | - | - |
| firefox | `hls-aes` | `sigkill` | FAIL | NO FILE | `lost_after_restart` | 0.5x | - | Queue state lost across browser restart (chrome.storage.session cleared) |
| firefox | `hls-aes` | `drop` | PASS | YES | `completed` | 1.025x | - | - |
