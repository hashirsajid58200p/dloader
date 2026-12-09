# Phase 6 — IDM-style UI

**Version:** `0.1.0` (unchanged)  
**Branch:** `phase-6-idm-ui`

---

## 1. What Changed

1. **Journal-backed progress telemetry**
   - Range and Segment engines emit `chunkMap` (compact `d/a/p/f/u` string), `connections`, and `speedLimitBps` on every progress snapshot.
   - Background persists `chunkMap` / connections / limits on the chrome.storage job record and appends downsampled `speedHistory` (~1 point / 5s, ring of 120) plus a global speed history key.

2. **Shared UI modules (no chart library)**
   - `src/shared/error-actions.js` — typed error → title, reason, suggested action.
   - `src/shared/speed-samples.js` — live ring buffer, persist downsample, chunk map encode/decode.
   - `src/ui/chunk-bar.js` — IDM-style segmented chunk bar (downsamples long maps).
   - `src/ui/speed-graph.js` — canvas speed graph.
   - `src/ui/job-card.js` — shared full/compact job card (manager + popup).

3. **Manager (primary UI)**
   - Recovery banner (from Phase 5), incognito warning, `beforeunload`.
   - Global controls: speed limit KB/s, default connections, auto-resume recovered, global speed graph.
   - Queue cards: state, %, speed, ETA, size, resumable badge, chunk map, per-job limit/connections, speed graph, typed errors + suggested actions, pause/resume/refresh/restart/retry/open/folder.
   - Documented default Downloads folder behavior in the global controls panel.

4. **Popup stays small**
   - Queue uses compact shared `renderJobCard`.
   - Settings: global speed limit + auto-resume recovered; note pointing to Manager for chunk map/graphs.
   - Existing Manager link retained.

5. **Accessibility**
   - Chunk bar and speed graphs expose `role="img"` + `aria-label`.
   - Controls use native labels; recovery banner `role="status"`; incognito `role="alert"`.
   - Keyboard: Tab through controls; `Ctrl/Cmd+Shift+R` resumes all recovered in Manager.

---

## 2. Verification

### CI (`npm run ci`)
- `npm run lint` → 0 errors
- `npm run typecheck` → 0 errors
- `npm test` → **52/52** unit tests + **11/11** testserver self-tests (includes `tests/ui-phase6.test.mjs`)
- `npm run build` → `dist/chrome/`, `dist/firefox/`, `dist/dloader-0.1.0-firefox.zip`

### Manual UI checks (recommended on your machine)
1. Load `dist/chrome/`, start a direct + HLS download from testserver.
2. Open Manager: confirm chunk map fills, speed graph moves, Resume/Pause work.
3. Kill/reopen browser: recovered banner + persisted speed history still plots.
4. Force `needs_refresh` / fail a job: typed reason + suggested action visible in manager and popup.

---

## 3. What Is Still Weak

1. **Live connection count changes** update the stored job field immediately but only take effect on the engine at next resume (pool size is fixed for an in-flight run).
2. **Popup compact cards** intentionally omit chunk map / graphs (Manager is the primary surface).
3. **Contrast** follows existing Matte Graphite / light tokens; no separate high-contrast theme.
4. **Playwright/browser chaos** for UI was not automated in this phase.
5. Companion UI copy remains present but companion stays default-off.

---

## 4. Decisions Before Phase 7

- No new dependencies or manifest permissions.
- Ready for **Phase 7 (full chaos + power-loss proof)** on your go-ahead.
