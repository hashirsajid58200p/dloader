# Phase 1 — Foundation Hygiene

**Version:** `0.1.0`  
**Branch:** `phase-1-foundation-hygiene`

---

## 1. What Changed

1. **Single-Source Constants (`src/shared/constants.js`):**
   - Centralized product identity (`PRODUCT_NAME`, `PRODUCT_FULL_NAME`), `FIREFOX_EXTENSION_ID`, `NATIVE_HOST_NAME`, `COMPANION_DAEMON_URL`, all storage key/prefix names, host URLs, heartbeat timings, and retention limits in one `// @ts-check` module. `scripts/build.mjs` imports `FIREFOX_EXTENSION_ID` directly from here.
2. **Eliminated Service Worker In-Memory Critical State:**
   - `src/background/dnr.js`: Replaced in-memory `nextRuleId` and `activeJobRules` Map with persisted session state (`dloader_dnr_rules`, `dloader_dnr_next_id`) under a storage mutex, checking live `chrome.declarativeNetRequest.getSessionRules()` IDs on every allocation so Service Worker wakes never collide with or leak rules.
   - `src/background/index.js`: Persisted notification metadata (`dloader_notif_meta`), moved `universalExtractCache` to per-tab session keys (`tab_extracted_<tabId>`, cleaned on tab close/navigation), moved direct download speed sampling fields (`lastSampleBytes`, `lastSampleAt`) onto job records, and re-attaches the direct download poller on SW wake if active direct jobs exist.
   - `companion_enabled: false` added to `DEFAULT_SETTINGS` in `src/shared/schema.js`: companion daemon and native messaging host remain untouched in `companion/`, completely off the reliability path by default.
3. **Race-Free Storage Layer (`src/shared/storage.js`):**
   - Replaced the monolithic `dloader_queue` array with **one key per job (`job_<id>`)** plus a separate ordered index (`job_index`) in `chrome.storage.local`.
   - Added a promise-based single-writer mutex (`withStorageLock`) serializing all read-modify-write paths (`job_index`, per-job `job:<id>`, `settings`, `history`, `notif_meta`, `dnr`, and per-tab `tab:<tabId>` / `split:<tabId>` in `src/background/sniffer.js`).
   - Updated `src/popup/index.js`, `src/manager/index.js`, `src/content/index.js`, `src/background/sniffer.js`, and `tools/chaos/index.mjs` to read/subscribe via the per-job layout.
4. **Removed All `innerHTML` & Added ESLint Gate:**
   - Replaced all 19 `innerHTML` assignments across `src/popup/index.js`, `src/manager/index.js`, and `src/content/index.js` with pure `document.createElement`, `document.createElementNS` (for Shadow-DOM SVGs), and `textContent`.
   - Added `eslint.config.mjs` banning `.innerHTML`, `.outerHTML`, `.insertAdjacentHTML()`, `document.write()`, `eval`, and `new Function`.
5. **Unified Dedicated Engine Worker + Host Heartbeat:**
   - **Chrome host:** `offscreen.html` (`src/offscreen/index.js`) created with `reasons: ['WORKERS', 'BLOBS']`.
   - **Firefox host:** Persistent `manager.html` tab (`src/manager/index.js`, guarded by `IS_FIREFOX` so Chrome's manager tab never competes with `offscreen.html`).
   - **Dedicated Worker:** `src/engine/worker.js` (bundled as `engine.worker.js`) runs the download/mux processor off the host UI thread; `src/engine/host-bridge.js` supervises the Worker, creates host-side Blob URLs from structured-cloned Blobs, auto-respawns crashed workers, and emits `HOST_HEARTBEAT` every 5s.
   - **Supervisor:** `src/background/host-manager.js` persists heartbeat state (`dloader_engine_host`), actively pings hosts, detects stale/dead hosts (`> 15s`), respawns them, and invokes recovery.
6. **Startup & Install Lifecycle Hooks:**
   - Wired both `chrome.runtime.onStartup` and `chrome.runtime.onInstalled` in `src/background/index.js` to bootstrap defaults, clear stale DNR rules, and run `runRecoveryPass()` (normalizing orphaned `downloading`/`muxing` jobs cleanly to `paused` with `recovered: true`, ready for Phase 5's OPFS `verifyTail` + URL refresh pass).
7. **Build Hygiene, Type Checking & CI:**
   - Moved build output out of the repository root into `dist/chrome/`, `dist/firefox/`, and `dist/dloader-0.1.0-firefox.zip` (overridable via `DLOADER_FIREFOX_OUT`), removed the 8 committed root build bundles from git, and added `dist/` to `.gitignore`.
   - Added `STORE_BUILD` build-time flag (`__STORE_BUILD__`, default `false`) in `scripts/build.mjs`.
   - Added `tsconfig.json` (`checkJs: true`, `noEmit: true`) + `src/types/chrome-env.d.ts`.
   - Added unit tests (`tests/storage.test.mjs`, `tests/dnr.test.mjs`, `tests/host-manager.test.mjs`) using Node's built-in `node:test`.
   - Added GitHub Actions CI workflow (`.github/workflows/ci.yml`) running `lint`, `typecheck`, `test`, and `build`.

---

## 2. Verification Results

### 2.1 CI Pipeline (`npm run ci`)
- `npm run lint` (`eslint .`) → **0 errors, 0 warnings** (verified zero `innerHTML` / `insertAdjacentHTML` across `src/`).
- `npm run typecheck` (`tsc --noEmit`) → **0 errors** across all `// @ts-check` modules (`constants.js`, `storage.js`, `dnr.js`, `host-manager.js`, `worker.js`, `host-bridge.js`, `offscreen/index.js`).
- `npm test` → **9/9 unit tests PASSED** (`storage.test.mjs`: 5/5 including 30 concurrent `putJob` + concurrent `updateJobRecord` race tests; `dnr.test.mjs`: 2/2; `host-manager.test.mjs`: 2/2) + **11/11 testserver self-tests PASSED**.
- `npm run build` & `STORE_BUILD=1 npm run build:js` → **PASSED**, generating `dist/chrome/`, `dist/firefox/`, and `dist/dloader-0.1.0-firefox.zip`.

### 2.2 End-to-End Cross-Browser Verification (Dedicated Worker Host)
Ran `npm run chaos -- --runs 1 --fault none --type all --browser all --size-mb 2` against the Phase 1 `dist/chrome` and `dist/dloader-0.1.0-firefox.zip` builds:
```text
[chaos] chromium | direct  | none (#1/1) ... PASS (completed, sha=true, overhead=1x, 916ms)
[chaos] chromium | hls     | none (#1/1) ... PASS (completed, sha=true, overhead=1x, 910ms)
[chaos] chromium | hls-aes | none (#1/1) ... PASS (completed, sha=true, overhead=1x, 907ms)
[chaos] firefox  | direct  | none (#1/1) ... PASS (completed, sha=true, overhead=1x, 2896ms)
[chaos] firefox  | hls     | none (#1/1) ... PASS (completed, sha=true, overhead=1x, 2745ms)
[chaos] firefox  | hls-aes | none (#1/1) ... PASS (completed, sha=true, overhead=1.001x, 2802ms)
Summary: 6/6 passed (100%), SHA-256 matches: 6/6
```

---

## 3. What Is Still Weak (Scheduled for Phases 2–5)

1. **No disk-backed chunk/segment staging yet:** `src/engine/processor.js` still buffers HLS/split downloads in RAM until completion (Phase 2 introduces OPFS + IndexedDB strict-durability journaling; Phases 3–4 replace direct/HLS/DASH downloads).
2. **Watchdog relies on awake SW:** Without the `alarms` manifest permission, `startHostWatchdog` checks heartbeats while the SW is awake and on every wake/message/startup; if we want periodic wakeups while completely idle with active worker jobs, we can consider `alarms` or rely on the host's own 5s `HOST_HEARTBEAT` message (which itself wakes the SW on Chrome/Firefox!).
3. **Node ESM warning during `node --test`:** `package.json` does not set `"type": "module"` (keeping `tailwind.config.js` as CommonJS), so Node logs a benign `MODULE_TYPELESS_PACKAGE_JSON` warning when importing `.js` files from `.mjs` tests.
4. **Companion note:** `companion/dloader_daemon.py` and `companion/dloader_host.py` remain untouched in the repo and are now gated off by default via `companion_enabled: false`.
5. **Not tested on this machine:** Flatpak Firefox (`org.mozilla.firefox 158.0`) was not exercised directly; Playwright Firefox `159.0` and Playwright Chromium `159.0.8154.6` were verified end-to-end.

---

## 4. Decisions Needed Before Phase 2

1. **Manifest permission (`unlimitedStorage`):** Phase 2 requires adding `"unlimitedStorage"` to `manifest.json` (and preserving it in Firefox's manifest transform) so OPFS + IndexedDB can stage multi-GB (e.g., 2 GB–10 GB) downloads without premature quota eviction. **May I add `"unlimitedStorage"` to `manifest.json` in Phase 2?**
2. **Test dependency (`fake-indexeddb`):** Phase 2 calls for crash-injection unit tests against the IndexedDB journal using `fake-indexeddb`. **May I add `fake-indexeddb` as a `devDependency` in Phase 2?**
