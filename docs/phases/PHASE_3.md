# Phase 3 — Range Chunk Engine (Direct Files)

**Version:** `0.1.0`  
**Branch:** `phase-3-range-chunk-engine`

---

## 1. What Changed

1. **Explicit Job State Machine (`src/engine/state-machine.js`):**
   - Formalized canonical states (`queued`, `downloading`, `paused`, `waiting_network`, `needs_refresh`, `verifying`, `assembling`, `handoff`, `done`, `failed`) with an explicit `ALLOWED_TRANSITIONS` table and `assertTransition()`.
   - Includes crash-only recovery transitions (`handoff -> verifying | downloading`) so killing the browser during handoff recovers cleanly without re-downloading committed chunks.
   - Maps canonical states to legacy UI status strings via `stateToLegacyStatus()` while preserving exact `job.state`, `job.errorCode`, and `job.error` on persisted records.
2. **Live Token-Bucket Rate Limiter (`src/engine/rate-limiter.js`):**
   - Added `TokenBucketLimiter` supporting live-adjustable global and per-job byte-rate caps (`0` = unlimited) and `AbortSignal`-aware waits, plus a sliding-window `SpeedMeter`.
3. **Constant-RAM Streaming Digests (`src/storage/digests.js`):**
   - Implemented streaming SHA-256 and MD5 (`createSha256()`, `createMd5()`) so multi-GB OPFS files are verified in 256 KB slices without loading the file into RAM.
   - Added `parseServerDigestHeader()` supporting RFC `Digest` / `Repr-Digest`, `x-goog-hash`, and plain 32-hex single-part S3 `ETag` MD5 digests.
4. **Range Chunk Engine (`src/engine/range-engine.js`):**
   - **Probing:** Runs `HEAD` (falling back to `GET Range: bytes=0-0`) to detect exact `totalSize`, Range support (`206` / `Accept-Ranges: bytes`), `ETag`, `Last-Modified`, and server digest headers.
   - **Host profiles:** Uses 4 MB chunks for files `>= 16 MB` and 1 MB chunks for files `< 16 MB`, defaulting to 4 parallel connections (configurable `1..16`, updated default `threads: 4` in `src/shared/schema.js`).
   - **Strict HTTP semantics:** Sends `Range: bytes=start-end` + `If-Range`, validates `206` + exact `Content-Range` bounds and body byte length (rejecting truncated streams), handles `416` (`validator_changed` if size changed), honors `429`/`503` `Retry-After`, and transitions `403`/`410` cleanly to `needs_refresh` (`url_expired`).
   - **Non-resumable honesty:** When a server lacks Range support (or ignores `Range` with `200`), streams into OPFS `payload.bin` with `resumable: false` visibly recorded (never fakes resumability).
   - **ETag / Last-Modified validator enforcement:** Detects mid-download file mutation, never mixes old and new bytes, resets cleanly once with visible `validator_changed` reason (loop-guarded to max 1 auto-restart).
   - **Per-chunk stall watchdog & same-host offline recovery:** Aborts stalled chunks after 6s of zero bytes; transitions to `waiting_network` on offline/socket failure and probes **only the same media host** (zero third-party calls) alongside `online`/`offline` events.
   - **Verification & zero-RAM handoff:** Runs streaming `DurableJobStore.verifyAll()` (CRC32 + exact length, auto-repairing up to 2 passes if needed) + optional server digest verification before transitioning to `handoff`, exposing the disk-backed OPFS `File` directly to `URL.createObjectURL(file)` → `chrome.downloads.download()`. OPFS staged data is deleted **only** after `chrome.downloads` confirms `state === 'complete'` and matching `fileSize` (`confirmHandoffComplete`).
5. **Worker, Host Bridge & Background Integration:**
   - Wired `RangeDownloadEngine` into `src/engine/worker.js` (`START_RANGE`, `RESUME_RANGE`, `PAUSE`, `CANCEL`, `SET_SPEED_LIMIT`, `CONFIRM_HANDOFF`, `HANDOFF_FAILED`), `src/engine/host-bridge.js` (zero-RAM Blob URL handoff + `browser.downloads.onChanged` confirmation), and `src/background/index.js` (routes all direct downloads through the durable Range engine and routes Pause/Resume/Cancel cleanly).
   - Updated `tools/chaos/index.mjs` to handle long `TMPDIR` paths for Chromium `SingletonSocket`, avoid double ETag mutation on `etag-change`, and validate Phase 3 recovery semantics.

---

## 2. Verification Results

### 2.1 CI Suite (`npm run ci`)
- `npm run lint` (`eslint .`) → **0 errors, 0 warnings**
- `npm run typecheck` (`tsc --noEmit` with `checkJs: true` covering `src/engine/state-machine.js`, `src/engine/rate-limiter.js`, `src/engine/range-engine.js`, `src/storage/digests.js`, and all prior modules) → **0 errors**
- `npm test` → **24/24 unit tests PASSED** + **11/11 testserver self-tests PASSED**, including 8 new Phase 3 tests in `tests/range-engine.test.mjs`:
  1. State machine transition enforcement and illegal jump rejection.
  2. Live-adjustable `TokenBucketLimiter` bandwidth capping and `AbortSignal` wakeup.
  3. Streaming SHA-256 & MD5 parity with `node:crypto` + server digest header parser.
  4. Real `testserver` integration: `drop` (RST), `stall`, `throttle` (429 `Retry-After`), and `no-range` (`resumable: false`) with exact SHA-256.
  5. Mid-download ETag change → visible `validator_changed` restart → exact v2 SHA-256 (never mixed bytes).
  6. Mid-download pause & resume → fetches only remaining chunks (`overhead <= 1.35x`).
  7. Expired URL (`410`) → clean `needs_refresh` (`url_expired`) state.
  8. Simulated crash during `handoff` state → resumes with **0 bytes re-downloaded**, re-verifies, completes handoff, and treats subsequent `resumeJob` on `done` as an idempotent no-op.
- `npm run build` → succeeded (`dist/chrome/`, `dist/firefox/`, `dist/dloader-0.1.0-firefox.zip`).

### 2.2 Direct Chaos Suite: Phase 0 Baseline vs. Phase 3 (`bench/results/phase3-direct.json`)
Ran `npm run chaos -- --type direct --fault all --browser all --runs 1 --size-mb 8 --out bench/results/phase3-direct`:

- **Overall Direct Pass Rate:** **7/22 (31.8%)** in Phase 0 baseline → **20/22 (90.9%)** in Phase 3 (**20/22 exact SHA-256 matches**).
- The **only** 2 remaining failures are `expire` (`chromium` + `firefox`), which cleanly enter `needs_refresh` (`url_expired`) as required in Phase 3; automatic URL re-extraction/refresh is Phase 5.

| Fault | Chromium (Baseline → Phase 3) | Firefox (Baseline → Phase 3) | Phase 3 Notes |
| :--- | :---: | :---: | :--- |
| `none` | PASS → **PASS** (`1x`) | PASS → **PASS** (`1x`) | Exact SHA-256 |
| `sigkill` | FAIL → **PASS** (`1.625x`, `524ms`) | FAIL → **PASS** (`2x`, `2451ms`) | Resumed from OPFS+IDB journal after `SIGKILL` |
| `close` | FAIL → **PASS** (`1.875x`, `513ms`) | FAIL → **PASS** (`2x`) | Resumed from OPFS+IDB journal after browser close |
| `offline` | FAIL → **PASS** (`1x`) | PASS → **PASS** (`1x`, `1044ms`) | `waiting_network` + same-host probe |
| `proxy-kill` | FAIL → **PASS** (`1.375x`, `1017ms`) | PASS → **PASS** (`1.375x`) | Recovered after proxy restart |
| `drop` | PASS → **PASS** (`1.125x`) | FAIL → **PASS** (`1.125x`) | Exact 1-chunk retry on mid-body RST |
| `stall` | FAIL → **PASS** (`1.125x`) | FAIL → **PASS** (`1.125x`) | 6s per-chunk stall watchdog triggered clean retry |
| `expire` | FAIL → FAIL (`needs_refresh`) | FAIL → FAIL (`needs_refresh`) | Clean `url_expired`; auto-refresh is Phase 5 |
| `etag-change` | FAIL → **PASS** (`2.383x`) | FAIL → **PASS** (`1.633x`) | Visible `validator_changed` + exact v2 SHA-256 |
| `no-range` | PASS → **PASS** (`1x`) | PASS → **PASS** (`1x`) | `resumable=false` reported honestly |
| `throttle` | FAIL → **PASS** (`1x`) | FAIL → **PASS** (`1x`) | Honored 429 `Retry-After` cleanly |

### 2.3 Real 2 GB (`2,147,483,648` bytes) Fault-Injected Download Test
Ran `npm run chaos -- --browser chromium --type direct --fault drop --size-mb 2048 --runs 1`:
- **Result:** **PASS** (`completed`, exact SHA-256 `9ec036df93410732b7907d5f0e1fe65998dcaa4136ee338a3b6653a1f86ff253`)
- **Total bytes fetched:** `2,151,677,951` / `2,147,483,648` (**`1.002x` overhead** — only 1 × 4 MB chunk repeated out of 512 chunks)
- **Total time (download + streaming CRC32 verification + OPFS handoff):** `28.71s`

### 2.4 Real `> 4 GB` (4.1 GiB / `4,404,019,200` bytes) OPFS Blob-URL Handoff Verification
Tested OPFS `File` → `URL.createObjectURL(file)` → `chrome.downloads.download()` handoff on both browsers using a sparse 4.1 GiB (`> 2^32` bytes) OPFS file inside the built `0.1.0` extension:

```text
CHROMIUM 4.1 GiB HANDOFF: {"state":"complete","fileSize":4404019200,"error":"","elapsedMs":6269,"opfsSize":4404019200}
FIREFOX  4.1 GiB HANDOFF: {"state":"complete","fileSize":4404019200,"error":"","elapsedMs":5036,"opfsSize":4404019200}
```

Both Chromium 159 and Firefox 159 completed the 4.1 GiB zero-RAM-copy handoff cleanly with exact byte count (`4,404,019,200`).

---

## 3. What Is Still Weak / Untested

1. **Expired URL auto-refresh (`expire`):** Currently stops cleanly in `needs_refresh` (`url_expired`). Re-extracting fresh signed URLs from source descriptors and verifying validators before resuming is Phase 5.
2. **Startup recovery pass & DNR re-registration across restarts:** Full `onStartup` recovery (running `verifyTail` over all unfinished jobs, checking `final_file_missing` on `done` jobs, re-registering DNR session rules before resume, and displaying the recovery banner) is Phase 5.
3. **HLS / DASH still on legacy `processor.js`:** Direct files now use `RangeDownloadEngine` + `DurableJobStore`; HLS and DASH segment streams will move onto `DurableJobStore` (`segments` layout) in Phase 4.
4. **8 MB kill-test overhead (`1.625x–2x`):** With 4 parallel 1 MB chunks in-flight on an 8 MB file, killing the browser at ~35% discards up to 4 MB of uncommitted in-flight bytes; on large files (like the 2 GB test above), the same in-flight window is `< 0.8%` (`1.002x` on drop).
5. **UI controls for Phase 3 features:** Live global/per-job speed limit controls, per-chunk progress map, and live speed graph are wired in the engine/worker RPC layer and will be exposed in the Manager UI in Phase 6.
6. **Untested platform:** Flatpak Firefox (`org.mozilla.firefox 158.0`) was not tested on this machine; Playwright Firefox `159.0` and Chromium `159.0.8154.6` were tested.
7. **Companion daemon:** `companion/` remains untouched and disabled by default (`companion_enabled: false`).

---

## 4. Decisions Needed Before Phase 4

- **No new dependencies or manifest permissions are needed for Phase 4** (`mediabunny` is already installed in `package.json` for streaming fMP4/MP4/TS remuxing; HLS/DASH segment staging uses the OPFS `segments` layout already built and tested in Phase 2).
- Ready to start **Phase 4 (Segment engine for HLS and DASH)** on your go-ahead.
