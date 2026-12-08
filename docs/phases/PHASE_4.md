# Phase 4 — Segment Engine (HLS & DASH)

**Version:** `0.1.0`  
**Branch:** `phase-4-segment-engine`

---

## 1. What Changed

1. **Unified HLS & DASH Manifest Parsers + Strict DRM Refusal (`src/engine/manifests.js`, re-exported by `src/background/parsers.js`):**
   - **HLS:** Parses Master (`#EXT-X-STREAM-INF`, `#EXT-X-MEDIA` audio groups & subtitles, `#EXT-X-SESSION-KEY`) and Media playlists (`#EXT-X-KEY` `NONE`/`AES-128` with key rotation & explicit/sequence IVs, `#EXT-X-MAP` with optional `BYTERANGE` including across discontinuities, `#EXT-X-BYTERANGE` explicit and RFC 8216 continuation offsets, `#EXT-X-DISCONTINUITY`, `#EXT-X-DISCONTINUITY-SEQUENCE`, and live playlist detection).
   - **DASH:** Parses multi-`<Period>` and multi-`<AdaptationSet>` MPDs with nested `<BaseURL>` inheritance across all four addressing modes:
     - `SegmentTemplate` (`$RepresentationID$`, `$Bandwidth$`, `$Number$`, `$Number%0Nd$`, `$Time$`, `$Time%0Nd$`, `$$`) with both `<SegmentTimeline>` (`t`, `d`, `r`, including `r="-1"`) and fixed `duration`/`timescale`/`startNumber`.
     - `SegmentList` (`<Initialization>`, `<SegmentURL media mediaRange>`).
     - `SegmentBase` (`<Initialization range>`, `indexRange`, `<BaseURL>`).
     - `BaseURL` single-file tracks (direct or split video+audio).
   - **Hard DRM refusal (`assertNotDrm`):** Detects Widevine, PlayReady, FairPlay (`skd://` / `com.apple.streamingkeydelivery`), Marlin, ClearKey, `SAMPLE-AES*`, non-identity HLS `KEYFORMAT`, and DASH `<ContentProtection>` CENC/EME tags, refusing immediately with typed `DloaderError(ERROR_CODES.DRM_PROTECTED)`.
2. **Constant-RAM OPFS Streaming Assembler & MediaBunny Muxer (`src/engine/assembler.js`, plus OPFS slice/output helpers in `src/storage/opfs.js`):**
   - Never builds a full-file `Blob` in RAM (`BufferTarget` is never used).
   - **`createOpfsTrackSource` (MediaBunny `CustomSource`):** Maps logical byte offsets across ordered OPFS segment files using binary search and reads only requested slices via `opfs.readSegmentSlice()` (4 MiB bounded cache).
   - **`createOpfsStreamTarget` (MediaBunny `StreamTarget`):** Writes muxed MP4/WebM output directly to OPFS `assembled.out` via `FileSystemSyncAccessHandle`.
   - **Streaming concatenation & graceful fallback:** Single-track fMP4 concatenates in 256 KB slices straight to OPFS; MPEG-TS attempts streaming MediaBunny MP4 remux and falls back cleanly to streaming `.ts` concatenation with a visible `fallbackWarning` if the codec cannot be remuxed; dual-track streams (video+audio) attempt streaming MediaBunny MP4/WebM mux and fall back cleanly to the video track rather than losing downloaded work.
3. **Crash-Only Segment Engine (`src/engine/segment-engine.js`):**
   - Moves HLS, DASH, and Split (`videoUrl` + `audioUrl`) streams onto `DurableJobStore` (`layout: 'segments'`), committing every init/media/audio segment strictly via `commitChunk()` (`OPFS writeSegmentFile -> flush -> CRC32 -> strict IndexedDB commit`).
   - Persists `segmentPlan` and fetched AES-128 raw key cache in the journal so `SIGKILL`/browser-close recovery resumes at exact segment boundaries without re-downloading finished segments.
   - Shares the unified `TokenBucketLimiter` (live global & per-job speed limits), 6s per-segment stall watchdog, `Content-Length` truncation check, `429`/`503` `Retry-After` backoff, `403`/`410` → `needs_refresh` (`url_expired`), and same-host-only `waiting_network` polling.
   - **Honest live HLS recording:** Marks live streams `resumable: false`, polls for new segments until `#EXT-X-ENDLIST` or user pause/stop, and cleanly verifies, assembles, and hands off all captured segments on stop.
   - Added crash-recovery transition `assembling -> verifying | downloading` in `src/engine/state-machine.js` and fixed `verifyAll()` in `src/storage/durable-store.js` so `layout: 'segments'` verifies every segment's exact CRC32 & length without failing if `totalSize` differs from the sum of raw tracks during post-assembly crash recovery.
4. **Single-Leader Engine Host Election (`src/engine/host-bridge.js`):**
   - **Real Firefox bug uncovered & fixed by chaos testing:** On Firefox relaunch after `SIGKILL`/`close`, Firefox's session restore could reopen a previous `manager.html` tab alongside a newly opened `manager.html` tab, causing two `engine.worker.js` instances to race on the same OPFS files (`NoModificationAllowedError`, `3.75x–4.8x` overhead, illegal state jumps).
   - Added Web Locks single-leader election (`navigator.locks.request('dloader_engine_host_leader', ...)`) so strictly one host owns the Engine Worker while any duplicate Manager tabs stay in automatic-failover standby.
5. **Worker, Background & Chaos Wiring:**
   - Routed `hls`, `dash`, and `split` jobs to `SegmentDownloadEngine` in `src/engine/worker.js` (sharing one `DurableJobStore` and global `TokenBucketLimiter` with `RangeDownloadEngine`; legacy `mp3` transcoding preserved on `processor.js`).
   - Added 6 scrubbed real-world manifest fixtures under `tests/fixtures/manifests/` and extended `tools/chaos/index.mjs` + `tools/testserver/index.mjs` with `hls-fmp4`, `hls-byterange`, `dash-template`, and `--matrix segments`.

---

## 2. Verification Results

### 2.1 CI Suite (`npm run ci`)
- `npm run lint` (`eslint .`) → **0 errors, 0 warnings**
- `npm run typecheck` (`tsc --noEmit` with `checkJs: true` covering `src/engine/manifests.js`, `src/engine/assembler.js`, `src/engine/segment-engine.js`, and all prior modules) → **0 errors**
- `npm test` → **36/36 unit tests PASSED** + **11/11 testserver self-tests PASSED**, including 12 new Phase 4 tests in `tests/segment-engine.test.mjs`:
  - All 6 scrubbed manifest fixtures (HLS master, HLS AES-128 key rotation + `EXT-X-MAP` + `BYTERANGE` continuations + `DISCONTINUITY`, HLS `SAMPLE-AES`/FairPlay DRM refusal, multi-Period DASH `SegmentTemplate` + `SegmentTimeline` + `$$`, DASH `SegmentList` + `SegmentBase`, DASH Widevine/PlayReady/CENC DRM refusal).
  - Real `testserver` HLS VOD (`drop`, `stall`, `throttle` + honest `.ts` fallback warning), HLS AES-128 pause/resume (fetching only missing segments), HLS fMP4 & BYTERANGE, DASH `SegmentTemplate` `drop` + post-handoff crash recovery with **0 extra bytes**, honest best-effort live HLS capture (`resumable: false`, clean finalize on pause).
  - **Real `ffmpeg`-verified MediaBunny OPFS streaming remux & dual-track mux:** Generated real H.264+AAC MPEG-TS and split MP4/M4A inputs and verified both single-track TS → MP4 remux AND dual-track video+audio → MP4 mux directly through OPFS `CustomSource` + `StreamTarget` (valid `ftyp` MP4 output, `remuxed: true`, zero `BufferTarget`).
- `npm run build` → succeeded (`dist/chrome/`, `dist/firefox/`, `dist/dloader-0.1.0-firefox.zip`).

### 2.2 Cross-Browser Segment Chaos Suite (`bench/results/phase4-segments.json`)
Ran `npm run chaos -- --matrix segments --browser all --runs 1 --out bench/results/phase4-segments` (40 real browser runs across Chromium 159 & Firefox 159):

- **Phase 0 Baseline (HLS + HLS-AES):** **10/18 passed (55.6%)** — 0/6 on `sigkill`/`close`, 0/2 on `stall`, DASH `SegmentTemplate` unsupported.
- **Phase 4 Result:** **40/40 PASSED (100.0%)**, **40/40 exact SHA-256 matches** (**20/20 Chromium 159**, **20/20 Firefox 159**)!

| Stream Type | Faults Tested | Chromium 159 | Firefox 159 | Typical Overhead |
| :--- | :--- | :---: | :---: | :---: |
| `hls` (VOD TS) | `none`, `sigkill`, `close`, `offline`, `proxy-kill`, `drop`, `stall`, `throttle` | **8/8 PASS** | **8/8 PASS** | `1.0x–1.25x` |
| `hls-aes` (AES-128) | `none`, `sigkill`, `close`, `drop` | **4/4 PASS** | **4/4 PASS** | `1.0x–1.25x` |
| `hls-fmp4` (`EXT-X-MAP`) | `none`, `sigkill` | **2/2 PASS** | **2/2 PASS** | `1.0x–1.25x` |
| `hls-byterange` | `none`, `drop` | **2/2 PASS** | **2/2 PASS** | `1.0x–1.03x` |
| `dash-template` | `none`, `sigkill`, `drop`, `stall` | **4/4 PASS** | **4/4 PASS** | `2.0x–2.33x` (video + audio tracks fetched) |

*(Note: `dash-template` overhead is measured against the video-only fallback file size because `testserver`'s DASH manifest contains equal-sized synthetic video + audio tracks; both tracks are durably downloaded, so `2.0x` = 100% video + 100% audio with `0.08x–0.33x` fault/kill retry overhead.)*

---

## 3. What Is Still Weak / Untested

1. **Expired URL auto-refresh & DNR re-registration across restarts:** If an HLS/DASH signed URL or segment expires (`403`/`410`), the job cleanly enters `needs_refresh` (`url_expired`), and full source-descriptor URL refresh + startup recovery pass (`final_file_missing`, automatic DNR rule re-registration on relaunch, recovery banner) are Phase 5.
2. **Legacy MP3 transcoding (`format.protocol === 'mp3'`):** Still runs through `processor.js` using `BufferTarget` (not on the OPFS chunk journal).
3. **MediaBunny muxing on synthetic `testserver` DASH/HLS streams:** `testserver` generates valid `0x47` TS sync headers and `ftyp`/`moof` box wrappers with deterministic AES-CTR payloads (not real H.264/AAC frames), so chaos runs exercise the fallback concatenation path while real MediaBunny OPFS streaming remux & dual-track mux are proven in `tests/segment-engine.test.mjs` using real H.264/AAC inputs.
4. **Untested platform:** Flatpak Firefox (`org.mozilla.firefox 158.0`) was not tested on this machine; Playwright Firefox `159.0` and Chromium `159.0.8154.6` were tested.
5. **Companion daemon:** `companion/` remains untouched and disabled by default (`companion_enabled: false`).

---

## 4. Decisions Needed Before Phase 5

- **No new dependencies or manifest permissions are needed for Phase 5** (source descriptors without stored cookies, automatic URL refresh on `needs_refresh`, DNR session rule re-registration on every resume, full startup recovery pass with `verifyTail` and `final_file_missing`, close/incognito warnings, and sleep/wake clock-gap detection all use APIs already permitted).
- Ready to proceed to **Phase 5 (Recovery, startup pass, and URL refresh)** on your go-ahead.
