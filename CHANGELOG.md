# Changelog

All notable changes to Dloader are documented in this file.

## Unreleased

- Reset extension and package version to `0.1.0` across manifests, build scripts, UI, and documentation.
- Added zero-dependency deterministic HTTP/HLS/DASH fault-injecting test server (`tools/testserver/`) with 11 passing self-tests.
- Added Chromium and Firefox chaos test harness (`tools/chaos/`) with killable proxy and Firefox RDP loader (`npm run chaos`).
- Recorded baseline chaos benchmark results (`bench/results/baseline.json` and `bench/results/baseline.md`: 17/40 passed, 42.5%).
- Added architecture audit map (`docs/phases/PHASE_0.md`) and manual/VM hard power-loss test protocol (`docs/testing/POWER_LOSS.md`).
- Added single-source identity/key constants (`src/shared/constants.js`) and race-free per-job storage (`job_<id>` + `job_index`) with promise mutex (`src/shared/storage.js`).
- Eliminated Service Worker in-memory critical state (persisted DNR rule ownership/IDs, notification metadata, tab extraction cache) and gated companion engine behind `companion_enabled` (default `false`).
- Removed all `innerHTML` usage across UI and content scripts and enforced via ESLint (`eslint.config.mjs`).
- Moved browser download engine into a dedicated Web Worker (`src/engine/worker.js` + `src/engine/host-bridge.js`) supervised by `src/background/host-manager.js` with heartbeat monitoring, respawn, and `onStartup`/`onInstalled` recovery hooks.
- Moved built outputs to `dist/chrome/`, `dist/firefox/`, and configurable Firefox zip (`DLOADER_FIREFOX_OUT`), added `STORE_BUILD` build flag, `tsconfig.json` (`checkJs`), unit tests (`node:test`), and GitHub Actions CI.
- Added `unlimitedStorage` permission, typed `DloaderError` vocabulary (`src/shared/errors.js`), persistent storage & quota pre-flight checks (`src/storage/quota.js`), and streaming CRC32 (`src/storage/crc32.js`).
- Added durable OPFS `FileSystemSyncAccessHandle` staging (`src/storage/opfs.js`), versioned IndexedDB strict-durability journal with rolling backup (`src/storage/journal.js`), and single write-order coordinator with `verifyTail` / streaming `verifyAll` (`src/storage/durable-store.js`).
- Added crash-injection unit tests with `fake-indexeddb` (`tests/durable-storage.test.mjs`) and real Chromium/Firefox restart persistence probe (`tests/browser-storage-probe.mjs`).
- Added explicit download job state machine (`src/engine/state-machine.js`), live-adjustable token-bucket rate limiter (`src/engine/rate-limiter.js`), and constant-RAM streaming SHA-256/MD5 digest verification (`src/storage/digests.js`).
- Added crash-only parallel Range chunk download engine (`src/engine/range-engine.js`) with HEAD/Range probing, `If-Range` & `Content-Range` validation, ETag-change visible restart (`validator_changed`), 429/503 `Retry-After` handling, 403/410 `needs_refresh`, 6s stall watchdog, same-host `waiting_network` polling, honest non-resumable fallback, and zero-RAM OPFS `File` handoff verified up to 4.1 GiB on Chromium and Firefox.
- Wired `RangeDownloadEngine` into the dedicated Engine Worker, host bridge, and background download router (`src/engine/worker.js`, `src/engine/host-bridge.js`, `src/background/index.js`), improving direct chaos benchmark pass rate from 7/22 (31.8%) to 20/22 (90.9%) (`bench/results/phase3-direct.json`).
- Replaced lightweight manifest parsers with full Service-Worker/Worker-compatible HLS & DASH parsers (`src/engine/manifests.js`, re-exported via `src/background/parsers.js`) supporting AES-128 key rotation, `EXT-X-MAP`, `EXT-X-BYTERANGE` continuations, discontinuities, multi-Period DASH `SegmentTemplate`/`SegmentTimeline`/`SegmentList`/`SegmentBase`/`BaseURL`, and strict DRM detection/refusal (`Widevine`, `PlayReady`, `FairPlay`, `SAMPLE-AES`, `CENC`).
- Added constant-RAM OPFS streaming assembler & MediaBunny muxer (`src/engine/assembler.js` using `CustomSource` + `StreamTarget`, zero `BufferTarget`) with automatic `.ts` / video-track fallback and visible warnings.
- Added crash-only `SegmentDownloadEngine` (`src/engine/segment-engine.js`) moving HLS, DASH, and Split streams onto `DurableJobStore` (`segments` layout) with honest best-effort live HLS capture, wired into `src/engine/worker.js`.
- Added Web Locks (`navigator.locks`) single-leader Engine Host election in `src/engine/host-bridge.js` preventing duplicate Firefox Manager tab workers from racing on OPFS/IndexedDB after session restore, achieving 40/40 (100%) pass rate and 40/40 SHA-256 matches on the cross-browser segment chaos suite (`bench/results/phase4-segments.json`).
- Added cookie-free source descriptors (`src/shared/source-descriptor.js`) persisted on every job for later URL refresh.
- Added URL refresh path (`src/background/url-refresh.js`) for `needs_refresh` / `url_expired`: YouTube re-extract, signed-URL resign, validator compare with explicit `restartRequired` when the server file changed, and segment playlist URL refresh for pending segments only.
- Re-register declarativeNetRequest session header rules on every resume; clear then register so rules survive browser restart correctly.
- Added full startup recovery pass (`src/background/recovery.js`): `verifyTail` via engine host, orphan → paused + recovered, `final_file_missing` for deleted completed files, recovery banner with Resume all, optional `auto_resume_recovered`.
- Added manager `beforeunload` while downloads are active, incognito warnings, toolbar badge for recovered / needs-refresh, and 90s sleep/wake clock-gap re-probe in Range and Segment engines.
- Added IDM-style manager UI: segmented chunk map (journal view), per-job and global canvas speed graphs with persisted 5s downsampled history, per-job connection/speed controls, global speed limit / threads / auto-resume, typed error reasons with suggested actions, and shared job-card rendering reused by the compact popup queue.
- Extended chaos harness with Phase 7 matrix (`--matrix phase7` / `randomized`), new faults (`window-close`, `host-respawn`, `slow`, `http-503`, `disk-quota`), `split` + `direct-large` download types, baseline comparison stats, engine-host warm-up, and `sendToEngineHost` timeout.
- Documented chaos reproduction commands in README; power-loss protocol remains in `docs/testing/POWER_LOSS.md`.
- Rewrote README problem-first with the reliability promise, Phase 7 benchmark table (528/528 vs 42.5% baseline), demo plan, and honest limits.
- Added `docs/architecture.md`, `docs/browsers.md`, `docs/store-build.md` (`STORE_BUILD` sketch, still off), and `docs/phases/PHASE_8.md` release checklist.
