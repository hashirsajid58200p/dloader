# Phase 0 — Architecture Audit & Chaos Test Rig

**Version:** `0.1.0`  
**Branch:** `phase-0-audit-and-test-rig`

---

## 1. Architecture Audit Map (Pre-Rewrite Baseline)

### 1.1 Every Place That Performs or Triggers a Download

| # | Path / Trigger | Entry File & Function | Execution Context | Mechanism | Limitations / Failure Modes |
| :-: | :--- | :--- | :--- | :--- | :--- |
| 1 | **Native HTTP Daemon** | `src/background/index.js` → `startDownloadJob()` → `src/background/native.js` → `startNativeDownload()` → `companion/dloader_daemon.py` (`POST /api/download`) | External local Python process (`127.0.0.1:47921`) | `yt-dlp` + `ffmpeg` (+ optional `aria2c`) writing to `~/.cache/dloader/jobs/<id>` then moving to `~/Downloads` | Out of reliability scope for pure-extension promise; currently auto-selected whenever `127.0.0.1:47921` responds. Will be gated behind `companion_enabled` (default `false`). |
| 2 | **Native Messaging (`stdio`)** | `src/background/native.js` → `connectStdioPort()` → `companion/dloader_host.py` | External stdio child process | `yt-dlp` + `ffmpeg` via Chrome/Firefox Native Messaging | Same as above; blocked in Flatpak Firefox; lacks pause/resume/proxy/integrity checks. |
| 3 | **Direct Browser Download** | `src/background/index.js` → `runBrowserDownloadJob()` (`format.protocol === 'direct' && !format.audioUrl`) | Browser native download manager (`chrome.downloads.download`) | Registers DNR session rules (`Referer`/`Origin`), delegates straight to `chrome.downloads.download()`, polls progress every 500ms | No chunked Range engine, no OPFS staging, no CRC/SHA verification, no `If-Range` validator checks, no URL expiry refresh, `chrome.storage.session` queue wiped on browser restart/SIGKILL. |
| 4 | **Browser HLS / Split / MP3 (Chrome)** | `src/background/index.js` → `ensureOffscreenDocument()` → `src/offscreen/index.js` → `src/engine/processor.js` (`runProcessorJob`) | Chrome MV3 Offscreen Document (`offscreen.html`) | Fetches all HLS segments or split video+audio streams **into RAM (`Blob`)**, optional AES-128 decrypt / TS sanitize / `mediabunny` remux / MP3 encode, creates `URL.createObjectURL(finalBlob)`, hands off to `chrome.downloads.download()` | Entire file held in RAM (`results[]` / `chunks[]` + `BufferTarget`); zero disk persistence; any crash/close/SIGKILL loses 100% of progress; no Range resume; no URL refresh. |
| 5 | **Browser HLS / Split / MP3 (Firefox)** | `src/background/index.js` → `ensureManagerTab(false)` → `src/manager/index.js` → `src/engine/processor.js` (`runProcessorJob`) | Persistent extension tab (`manager.html`) | Same `processor.js` pipeline as Chrome offscreen | Same RAM & zero-durability flaws; additionally fails immediately if user closes the `manager.html` tab. |
| 6 | **Subtitle Download** | `src/background/index.js` → `startSubtitleDownload()` | Background SW / Event Page | Direct `chrome.downloads.download()` | Not tracked in queue/history; no header injection. |
| 7 | **Thumbnail Download** | `src/background/index.js` → `startThumbnailDownload()` | Background SW / Event Page | Optional `HEAD` check on `maxresdefault.jpg` → temporary DNR header rule (cleaned via 8s `setTimeout`) → `chrome.downloads.download()` | `setTimeout` cleanup is lost if SW sleeps before 8s, leaking DNR session rules. |
| 8 | **Quick Download Shortcut** | `src/background/index.js` → `chrome.commands.onCommand` (`QUICK_DOWNLOAD`) & `QUICK_DOWNLOAD_BEST` | Background SW / Event Page | Selects first non-DRM media item's top format and calls `startDownloadJob()` | Same underlying paths (#1–#5). |

---

### 1.2 Every In-Memory State Variable (Lost on Service Worker / Host Sleep or Crash)

| File | Variable / Structure | Purpose | Impact When Process Dies |
| :--- | :--- | :--- | :--- |
| `src/background/index.js` | `offscreenCreating` (`Promise \| null`) | Mutex preventing duplicate `chrome.offscreen.createDocument` calls | Safe to lose (re-checked via `getContexts`). |
| `src/background/index.js` | `notificationPaths` (`Map<notifId, {filePath, downloadId}>`) | Maps OS notification click → reveal/open file | Clicking a notification after SW wake silently does nothing. |
| `src/background/index.js` | `directPollTimer` (`number \| null`) | `setInterval(500ms)` polling `chrome.downloads.search` for speed/ETA | Stops updating progress/speed/ETA after SW sleep; never restarted on wake. |
| `src/background/index.js` | `directSpeedSamples` (`Map<downloadId, {bytes, time}>`) | Previous sample for speed calculation | Minor (rebuilt on next sample, if poller restarts). |
| `src/background/index.js` | `universalExtractCache` (`Map<tabId, lastUrl>`) | Prevents duplicate `extractViaNative` calls per tab/URL | Causes redundant extractions after SW wake; never cleaned on `tabs.onRemoved` (unbounded leak). |
| `src/background/dnr.js` | `nextRuleId` (`number`, starts `10000`) | Allocates unique DNR session rule IDs | Resets to `10000` on SW wake → **collides with and overwrites existing active session rules**. |
| `src/background/dnr.js` | `activeJobRules` (`Map<jobId, number[]>`) | Tracks DNR rule IDs per job for cleanup | Lost on SW wake → `clearHeaderRules(jobId)` becomes a no-op, leaking stale `Referer`/`Origin` rules until extension reinstall. |
| `src/background/native.js` | `port` (`chrome.runtime.Port \| null`) | Native Messaging stdio port | Disconnects on SW sleep. |
| `src/background/native.js` | `pollTimer` (`number \| null`) | `setInterval(500ms)` polling `GET /api/jobs` | Stops polling native jobs on SW sleep until UI wakes SW and calls `GET_TAB_STATE`. |
| `src/background/native.js` | `statusCache` (`Object`) | Cached companion capabilities (`connected`, `transport`, `ytDlp`, `ffmpeg`, `aria2c`, `downloadDir`) | Re-probed on SW wake. |
| `src/background/native.js` | `pendingRequests` (`Map<reqId, {resolve, timer}>`) | In-flight stdio RPC resolvers | Lost on SW termination. |
| `src/background/native.js` | `downloadHandlers` (`Map<jobId, callbacks>`) | Native job progress/complete/error/fallback callbacks | Lost on SW sleep → completion notifications and browser-fallback handoffs missed until re-attached. |
| `src/background/sniffer.js` | `requestHeadersCache` (`Map<requestId, headers>`, max 400) | Bridges `onSendHeaders` → `onHeadersReceived` within a single HTTP request | Acceptable short-lived per-request cache; only affects requests in flight at exact moment of SW kill. |
| `src/background/youtube.js` | `cipherCache` (`Map<playerJsUrl, ops[]>`) | Parsed `signatureCipher` decipher ops from YouTube `base.js` | Re-fetchable cache; safe to lose. |
| `src/engine/processor.js` | `activeJobs` (`Map<jobId, {paused, canceled, controllers, resumeResolvers}>`) | Active in-memory fetch controllers & pause/resume promises | **Critical:** All in-flight downloads, partial buffers (`results[]`, `chunks[]`), and pause states are permanently lost if offscreen/manager/browser dies. |
| `src/engine/processor.js` | `blobUrls` (`Map<jobId, blobUrl>`) | Tracks created `blob:` URLs until `chrome.downloads` completes | **Critical:** Blob memory leaked or invalidated if worker dies before `downloads.download` finishes reading. |
| `src/engine/processor.js` | `mp3EncoderReady`, `workerUrlConfigured` (`boolean`) | Lazy init flags | Safe to re-init. |
| `src/popup/index.js` | `currentTabId`, `currentView`, `lastMainTab`, `state`, `expandedMediaIds`, `collapsedCards`, `mediaActiveTab`, `toastTimer` | Ephemeral popup UI view state | Expected to be ephemeral (rebuilt on popup open). |
| `src/content/index.js` | `inlineButtonEnabled`, `skipAdVideos`, `dismissedForUrl`, `activeHost`, `activeShadow`, `activeVideo`, `adObserver`, `popoverOpen`, `popoverTab`, `currentMedia`, `activeJobId`, `domScanTimer` | Per-tab DOM overlay state | Expected to be ephemeral per page lifecycle. |
| `src/content/page-hook.js` | `lastHref`, `window.__dloaderPageHookLoaded` | SPA navigation detector | Expected to be ephemeral per page lifecycle. |

---

### 1.3 Every Storage Key (`chrome.storage`)

| Storage Area | Key | Written By | Read By | Durability & Known Races |
| :--- | :--- | :--- | :--- | :--- |
| `chrome.storage.session` | `dloader_queue` | `src/background/index.js` (`saveQueue`, `updateJob`, `syncPersistedNativeJobs`) | `background/index.js`, `sniffer.js` (`updateTabBadge`), `popup/index.js`, `manager/index.js`, `content/index.js` | **Ephemeral:** Wiped completely on browser restart/crash! Also suffers from **read-modify-write races** when concurrent `updateJob()` calls overlap (`getQueue()` → mutate → `set`). |
| `chrome.storage.session` | `dloader_native_status` | `src/background/native.js` (`pingNativeHost`) | `src/manager/index.js` | Ephemeral; rebuilt on ping. |
| `chrome.storage.session` | `tab_media_<tabId>` | `src/background/sniffer.js` (`setTabMedia`, `upsertTabMedia`, `clearTabMedia`) | `background/index.js`, `sniffer.js`, `popup/index.js` | Ephemeral per-tab; **read-modify-write race** when multiple `webRequest` responses arrive concurrently for the same tab. |
| `chrome.storage.session` | `tab_meta_<tabId>` | `src/background/sniffer.js` (`setTabMeta`, `clearTabMedia`) | `sniffer.js` | Ephemeral per-tab; same read-modify-write race on concurrent updates. |
| `chrome.storage.session` | `split_yt_<tabId>` | `src/background/sniffer.js` (`handleSplitPlatformStream`) | `sniffer.js` | Ephemeral; cleaned on tab close/navigation. |
| `chrome.storage.session` | `split_meta_<tabId>` | `src/background/sniffer.js` (`handleSplitPlatformStream`) | `sniffer.js` | Ephemeral; cleaned on tab close/navigation. |
| `chrome.storage.local` | `dloader_settings` | `src/background/index.js` (`onInstalled`, `SAVE_SETTINGS`) | `sniffer.js`, `background/index.js`, `popup/index.js`, `manager/index.js`, `content/index.js` | Persisted across restarts. |
| `chrome.storage.local` | `dloader_history` | `src/background/index.js` (`addHistoryEntry`, `CLEAR_HISTORY`) | `background/index.js`, `popup/index.js`, `manager/index.js` | Persisted across restarts (capped at 80 entries); read-modify-write race if two downloads finish simultaneously. |

*(No IndexedDB or OPFS storage exists yet in the baseline.)*

---

### 1.4 Every Message Type (Runtime, Tab, Window, Native)

#### `chrome.runtime.sendMessage` → Background (`src/background/index.js`)
- **From Content Script (`src/content/index.js`):**
  - `PAGE_META_UPDATE` — page title, thumbnail, duration, DRM flag, subtitles, `hasVideo`, `pageUrl`
  - `REPORT_PLATFORM_MEDIA` — DOM or social JSON-extracted `MediaItem`
  - `REPORT_YOUTUBE_RAW` — YouTube `videoId`, `playerJsUrl`, `playerResponse`
  - `CLEAR_TAB_MEDIA` — clears per-tab media on SPA route change
  - `GET_MY_TAB_MEDIA` — fetches detected media + active jobs for floating popover
  - `START_DOWNLOAD` — dispatches `{ media, format }` download
  - `DOWNLOAD_SUBTITLE` — downloads subtitle track
  - `DOWNLOAD_THUMBNAIL` — downloads video thumbnail
- **From Popup / Manager (`src/popup/index.js`, `src/manager/index.js`):**
  - `GET_TAB_STATE` — returns `{ media, queue, history, settings, nativeStatus }`
  - `PING_NATIVE` — probes companion daemon/host
  - `OPEN_MANAGER` — focuses/opens `manager.html`
  - `RESCAN_TAB` — re-runs YouTube/native extract + sends `COLLECT_PAGE_MEDIA` to tab
  - `START_DOWNLOAD`, `QUICK_DOWNLOAD_BEST`, `DOWNLOAD_SUBTITLE`, `DOWNLOAD_THUMBNAIL`
  - `PAUSE_JOB`, `RESUME_JOB`, `CANCEL_JOB`, `RETRY_JOB`
  - `CLEAR_COMPLETED_QUEUE`, `CLEAR_HISTORY`
  - `OPEN_DOWNLOAD`, `SHOW_DOWNLOAD`
  - `SAVE_SETTINGS`
- **From Offscreen / Firefox Manager Worker (`src/offscreen/index.js`, `src/manager/index.js`):**
  - `OFFSCREEN_PROGRESS` — progress/speed/bytes/segments update
  - `OFFSCREEN_READY_FOR_SAVE` — passes `{ blobUrl, filename, sizeBytes }` to trigger `chrome.downloads.download`
  - `OFFSCREEN_ERROR` — reports worker failure

#### `chrome.runtime.sendMessage` → Offscreen (`target: 'offscreen'`) & Firefox Manager Worker (`target: 'manager_worker'`)
- `START_OFFSCREEN_DOWNLOAD` (Chrome) / `START_WORKER_DOWNLOAD` (Firefox)
- `PAUSE_OFFSCREEN_JOB`
- `RESUME_OFFSCREEN_JOB`
- `CANCEL_OFFSCREEN_JOB`
- `REVOKE_BLOB_URL`

#### `chrome.tabs.sendMessage` → Content Script (`src/content/index.js`)
- `COLLECT_PAGE_MEDIA` — triggers immediate `scanAndReportPage()`

#### `window.postMessage` (MAIN-world `page-hook.js` → Isolated `content/index.js`)
- `DLOADER_PLATFORM_MEDIA` — Instagram/Facebook extracted media JSON
- `DLOADER_YOUTUBE_PLAYER_RAW` — intercepted `/youtubei/v1/player` or `ytInitialPlayerResponse`
- `DLOADER_ROUTE_CHANGE` — YouTube SPA navigation (`yt-navigate-start`, `yt-navigate-finish`, `popstate`)

#### Companion Transports (Off Reliability Path)
- **HTTP (`127.0.0.1:47921`):** `GET /api/ping`, `GET /api/jobs`, `POST /api/extract`, `POST /api/download`, `POST /api/pause`, `POST /api/resume`, `POST /api/cancel`, `POST /api/open`
- **Stdio (`com.dloader.host`):** Request actions `PING`, `EXTRACT`, `DOWNLOAD`, `CANCEL`, `OPEN_PATH`; response types `PING_RESULT`, `EXTRACT_RESULT`, `DOWNLOAD_PROGRESS`, `DOWNLOAD_COMPLETE`, `DOWNLOAD_ERROR`

---

### 1.5 `innerHTML` Audit (For Phase 1 Removal)
19 total `innerHTML` assignments across `src/`:
- **Data-interpolating (XSS risk):**
  - `src/popup/index.js:335` (`Best ${videoFormats[0].label}`)
  - `src/popup/index.js:494` (`${activeList.length - 5} more`)
  - `src/content/index.js:435` (`Best ${videoFormats[0].label || 'MP4'}`)
  - `src/content/index.js:410` (`chrome.runtime.getURL(...)` template)
- **Static markup/SVG icon inserts:** `src/manager/index.js:60`, `src/popup/index.js:165,379,415,466,492`, `src/content/index.js:400,443,451,477,480,481,508,516,517,553,902`. All will be replaced with `createElement`/`textContent` and enforced by ESLint in Phase 1.

---

### 1.6 Companion Status Note
- `companion/dloader_daemon.py` and `companion/dloader_host.py` remain untouched in the repository.
- On this host machine, `dloader-companion.service` is currently active on `127.0.0.1:47921`. To ensure baseline chaos tests measure the **pure in-browser engine** without modifying host services or pre-baseline extension code, `tools/chaos/proxy.mjs` blocks port `47921` inside the browser test session.
- In Phase 1+, companion routing will be explicitly gated behind `companion_enabled` (default `false`).

---

## 2. What Was Built in Phase 0

1. **Versioning & Changelog:**
   - Set version to `0.1.0` in `package.json`, `manifest.json`, `scripts/build.mjs` (Firefox manifest + `dloader-0.1.0-firefox.zip`), `popup.html`, `README.md`, and `SECURITY.md`.
   - Added `CHANGELOG.md` with an `Unreleased` section.
2. **Deterministic Fault-Injecting Test Server (`tools/testserver/`):**
   - `tools/testserver/generator.mjs` — O(1)-seekable AES-256-CTR deterministic byte generator supporting 5 MB to 4 GB+ virtual files in constant RAM, deterministic streaming SHA-256, 188-byte-aligned MPEG-TS generator, ISOBMFF fMP4 box generator, and AES-128-CBC HLS segment encryption.
   - `tools/testserver/index.mjs` — zero-dependency HTTP server supporting per-path and per-request modes (`range`, `no-range`, `drop` RST/truncate, `slow`, `stall`, `expire` 403/410 with HMAC tokens, `etag-change`, `throttle` 429/503 with `Retry-After`), HLS playlists (VOD, AES-128, `EXT-X-MAP`, `EXT-X-BYTERANGE`), DASH manifests (`BaseURL` and `SegmentTemplate`), segment-level fault injection, `/__stats` byte/request telemetry, `/__meta/sha256`, and `/player`.
3. **Chaos Harness (`tools/chaos/`):**
   - `tools/chaos/proxy.mjs` — local killable HTTP forward proxy supporting abrupt TCP reset (`cutNetwork()` / `restoreNetwork()`) and blocking `127.0.0.1:47921` to isolate the browser engine.
   - `tools/chaos/index.mjs` — launches Chromium and Firefox with persistent profiles and the unpacked/staged extension, triggers downloads, injects faults (`none`, `sigkill`, `close`, `offline`, `proxy-kill`, `drop`, `stall`, `expire`, `etag-change`, `no-range`, `throttle`), relaunches on the same profile where applicable, verifies SHA-256, and writes JSON + Markdown reports to `bench/results/`.
   - Wired `npm run chaos -- --runs N --fault <name>` in `package.json`.
4. **Power-Loss Protocol (`docs/testing/POWER_LOSS.md`):**
   - Step-by-step QEMU/`virsh` and VirtualBox hard power-off test protocol (20+ runs, Linux + Windows guests), SHA-256 verification commands, host byte-overhead calculation, real-machine shutdown check, and results table template.

---

## 3. Verification & Baseline Chaos Results

### 3.1 Verification Commands Run

1. **Extension build (`0.1.0`):**
   ```text
   $ npm run build
   tailwindcss -i ./styles.src.css -o ./styles.css --minify  -> Done in 1085ms
   node scripts/build.mjs -> Dloader build complete. Exported Firefox zip -> /home/hashirsajid58200p/Videos/dloader-0.1.0-firefox.zip
   ```
2. **Test server & proxy self-tests (`11/11` passed):**
   ```text
   $ node tools/testserver/selftest.mjs
   testserver + AES-128 + 4GB seek self-tests: ALL 11 PASSED
   ```
   Verified: 4 GB O(1) byte-range seek without RAM blowup, non-16-byte-aligned Range stitch SHA-256 determinism, `no-range` 200, `slow` bandwidth cap, `drop` RST, `stall` hang, `expire` 403, `etag-change` + `If-Range` 200 fallback, `throttle` 503 + `Retry-After`, HLS (`vod`, `aes128`, `fmp4`, `byterange`) + AES-128 decryption SHA-256 match, and DASH (`BaseURL` + `SegmentTemplate`).
3. **Baseline Chaos Matrix (`bench/results/baseline.json` & `bench/results/baseline.md`):**
   ```text
   $ npm run chaos -- --matrix baseline --size-mb 5 --out bench/results/baseline
   Summary: 17/40 passed (42.5%), SHA-256 matches: 18/40
   ```
   - **Browsers tested:** Playwright Chromium `159.0.8154.6` (`--headless=new`) and Playwright Firefox `159.0` (headless + Firefox RDP `installTemporaryAddon`).
   - **Not tested on this machine yet:** Flatpak Firefox (`org.mozilla.firefox 158.0`) — Playwright's non-Flatpak Firefox 159 was used for automated chaos testing.

### 3.2 Baseline Failure Breakdown (Current Browser Engine)

| Fault Class | Chromium (`direct` / `hls` / `hls-aes`) | Firefox (`direct` / `hls` / `hls-aes`) | Root Cause Observed |
| :--- | :---: | :---: | :--- |
| `none` (clean) | 3/3 PASS | 3/3 PASS | Baseline happy path works on both browsers (`1.0x` overhead, exact SHA-256). |
| `sigkill` | **0/3 FAIL** | **0/3 FAIL** | `lost_after_restart` — `chrome.storage.session` cleared on kill; `processor.js` holds all HLS bytes in RAM; zero disk staging/journal. |
| `close` (graceful) | **0/2 FAIL** | **0/2 FAIL** | `lost_after_restart` — same: graceful close wipes all in-flight state and progress. |
| `stall` | **0/2 FAIL** | **0/2 FAIL** | `timeout_downloading` — direct downloads have no stall timeout; HLS segment stall hangs past retry budget. |
| `expire` (403) | **0/1 FAIL** | **0/1 FAIL** | No URL refresh flow (`NETWORK_FAILED` / `SERVER_FORBIDDEN`). |
| `etag-change` | **0/1 FAIL** | **0/1 FAIL** | No `If-Range` validator tracking or explicit `validator_changed` handling. |
| `throttle` (429) | **0/1 FAIL** | **0/1 FAIL** | No `Retry-After` handling (`timeout_downloading` / `SERVER_FAILED`). |
| `proxy-kill` | 0/1 direct, 1/1 hls | 0/1 direct, 1/1 hls | Direct `chrome.downloads` fails (`NETWORK_FAILED`); HLS survives only if retries happen to land after proxy returns (with `1.25x–1.33x` overhead). |
| `drop` (TCP RST) | 3/3 PASS | 0/1 direct, 2/2 hls | Chromium `chrome.downloads` auto-retried once (`1.378x`); Firefox direct failed outright (`NETWORK_FAILED`). |
| `no-range` | 1/1 PASS | 1/1 PASS | Completed, but UI never flags `resumable: false`. |
| `offline` (DevTools) | 1/1 PASS* | 1/1 PASS* | *Caveat below: Playwright `context.setOffline(true)` only emulates offline in page/DevTools contexts and does not cut browser-process `chrome.downloads` sockets (`proxy-kill` is the true network blackout test). |

---

## 4. What Is Still Weak (Honest Assessment)

1. **`offline` emulation vs. `proxy-kill`:** `context.setOffline(true)` does not sever `chrome.downloads` sockets on Chromium/Firefox, so for direct downloads `proxy-kill` is the authoritative network-cut fault until Phase 3 moves direct downloads into the worker `fetch()` Range engine (where `setOffline(true)` and `online`/`offline` events both apply directly).
2. **DASH chaos scenarios:** `tools/testserver` already serves both `BaseURL` and `SegmentTemplate` DASH manifests, and `tools/chaos` will add `dash-baseurl` and `dash-template` download types once Phase 4 implements the DASH segment engine (the current v4 engine cannot parse `SegmentTemplate` at all).
3. **Large-file (2 GB+) and multi-run randomized matrix:** Phase 0 baseline used 5 MB direct / 3 MB HLS (`--runs 1`, 40 total runs) to verify the rig end-to-end quickly. Phase 3 and Phase 7 will exercise 2 GB+ files and 100+ randomized runs per fault class.
4. **No lint / typecheck yet:** ESLint and `tsconfig.json` (`checkJs`) are scheduled for Phase 1.

---

## 5. Decisions Needed Before Phase 1

1. **DevDependencies for Phase 1:** Phase 1 requires ESLint (banning `innerHTML` and `insertAdjacentHTML`) and TypeScript (`tsc --noEmit` with `checkJs` for `// @ts-check` JSDoc modules). May I add `eslint` and `typescript` to `devDependencies` (plus `vitest` or Node's built-in `node:test` — zero extra dep — for unit tests)?
2. **Build output directory (`dist/`):** Confirm moving built outputs (`background.js`, `content.js`, `page-hook.js`, `popup.js`, `manager.js`, `offscreen.js`, `styles.css`, `mediabunny.worker.js`) out of the repo root into `dist/chrome/` (and `dist/dloader-0.1.0-firefox.zip`, configurable via `DLOADER_FIREFOX_OUT`), removing those generated files from git tracking in Phase 1.
3. **Companion gating flag (`companion_enabled`):** Confirm adding `companion_enabled: false` to `DEFAULT_SETTINGS` in Phase 1 so the companion daemon/host stays in the repo untouched but is completely off the reliability path by default.

