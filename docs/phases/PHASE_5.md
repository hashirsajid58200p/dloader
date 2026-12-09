# Phase 5 — Source Descriptors, URL Refresh, Recovery Pass, Close Handling

**Version:** `0.1.0` (unchanged)  
**Branch:** `phase-5-url-refresh-recovery`

---

## 1. What Changed

1. **Source descriptors (no cookies on disk)** — `src/shared/source-descriptor.js`
   - Every browser job persists a `sourceDescriptor`: page URL, extractor (`youtube` / `sniffer` / `signed_direct` / `hls` / `dash` / `split` / `direct`), params (video id, tab id, signed path), sanitized headers (`referer` / `origin` / `user-agent` / `accept*` only), and format selection fingerprint.
   - Cookie / Authorization headers are stripped. Resume uses `credentials: 'include'` so the browser re-attaches cookies without reading them into JS.
   - Wired at job creation in `src/background/index.js`.

2. **URL refresh on `needs_refresh`** — `src/background/url-refresh.js`
   - Re-extracts YouTube via existing Innertube path and matches format by height/protocol/label.
   - Re-signs testserver-style `token`+`exp` URLs via `/__control/sign`.
   - Re-sniffs from a live tab when `tabId` is stored; otherwise keeps URL and relies on credentials + DNR.
   - Probes validators and compares size/ETag. Same file → continue remaining chunks. Different file → `validator_changed` + `restartRequired` (never silent restart).
   - Engine reports `url_expired` → UI status `needs_refresh` → automatic one-shot refresh (`autoRefreshOnExpiry`). Manual `REFRESH_JOB` / Resume also work.
   - Segment engine: `resumeJob` accepts `newUrl` / `newAudioUrl` / `headers` and `_refreshPendingSegmentUrls` updates only non-done segment URLs.

3. **DNR re-registration on every resume**
   - `clearHeaderRules` then `registerHeaderRules` at start and on every `resumeBrowserJob` (session rules do not survive browser restart).
   - Unit test covers restart → clear → re-register (`tests/dnr.test.mjs`).

4. **Full startup recovery pass** — `src/background/recovery.js`
   - Runs on `onStartup`, `onInstalled`, and host respawn.
   - `verifyTail` via engine host (`VERIFY_TAIL_JOB`).
   - Orphaned `downloading` / `muxing` / `waiting` / `verifying` / `assembling` / `handoff` → `paused` + `recovered: true`.
   - Completed jobs whose download file was deleted → `final_file_missing` (not a hard crash).
   - Recovery banner in `chrome.storage.local` (`dloader_recovery_banner`) with Resume all / Dismiss in the manager.
   - Setting `auto_resume_recovered` (default `false`): restore paused; optional auto-resume.

5. **Close / incognito / sleep-wake**
   - Manager `beforeunload` while downloads are active (best-effort; cannot block browser close).
   - Toolbar badge: `%` active, `↻` recovered paused, `!` needs refresh / errors.
   - Incognito detection + warn on job and manager page (ephemeral storage is not resumable).
   - Range + Segment engines re-probe after a 90s wall-clock gap (`CLOCK_GAP_MS`) instead of trusting stale sockets.

---

## 2. Verification Results

### 2.1 CI (`npm run ci`)
- `npm run lint` → **0 errors, 0 warnings**
- `npm run typecheck` → **0 errors** (new modules included in `tsconfig.json`)
- `npm test` → **48/48 unit tests PASSED** + **11/11 testserver self-tests PASSED**, including:
  - Source descriptor cookie stripping, YouTube descriptor, signed URL parse, format match, validator compare
  - Recovery pass: orphan → paused, `final_file_missing`, live host_respawn skip, clock-gap helper
  - DNR re-register after simulated session wipe
  - Live testserver: resign expired URL + `refreshJobUrl` for `signed_direct`
- `npm run build` → `dist/chrome/`, `dist/firefox/`, `dist/dloader-0.1.0-firefox.zip`

### 2.2 Browser chaos (`expire`)
- Attempted `npm run chaos -- --matrix direct --fault expire --browser chromium --runs 1`.
- **Not run:** Playwright Chromium binary missing on this machine (`npx playwright install` required). Recorded as harness error in `bench/results/phase5-expire.json`.
- Expire/refresh path is covered by unit tests against the real testserver (`tests/url-refresh.test.mjs`). Full browser expire matrix is deferred until Playwright browsers are installed (or Phase 7).

---

## 3. What Is Still Weak / Untested

1. **Browser-level expire chaos** — needs Playwright browser install on this host.
2. **YouTube live refresh** — unit-tested matching logic only; not exercised against a real YouTube tab in this phase.
3. **MP3** — still on legacy `processor.js` (RAM / not journaled).
4. **Flatpak Firefox** — not tested.
5. **Companion** — untouched; still default off (`companion_enabled: false`).

---

## 4. Decisions Needed Before Phase 6

- No new dependencies or manifest permissions were added.
- Ready for **Phase 6 (IDM-style UI)** on your go-ahead: chunk map, speed graphs, shared popup/manager rendering, typed error actions.
