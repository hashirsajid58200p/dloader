# Phase 2 — Durable Storage Layer (OPFS + IndexedDB Strict Journal)

**Version:** `0.1.0`  
**Branch:** `phase-2-durable-storage-layer`

---

## 1. What Changed

1. **Manifest & Persistent Storage Quota:**
   - Added `"unlimitedStorage"` to `manifest.json` (preserved automatically in Firefox's manifest transform).
   - Added `src/shared/errors.js` defining the canonical typed `ErrorCode` union (`network_offline`, `server_no_range`, `url_expired`, `validator_changed`, `disk_full`, `quota_exceeded`, `drm_protected`, `extractor_failed`, `final_file_missing`, `handoff_failed`, `storage_corrupt`, `http_error`, `stalled`, `cancelled`), `DloaderError`, and `classifyStorageError()`.
   - Added `src/storage/quota.js`: `ensurePersistentStorage()` (`navigator.storage.persist()`, invoked on host startup in `src/engine/host-bridge.js` and worker `DurableJobStore.init()`) and `assertStorageSpace()` (`navigator.storage.estimate()` with 16 MB safety headroom, raising typed `quota_exceeded` or `disk_full` early before staging).
2. **Streaming CRC32 (`src/storage/crc32.js`):**
   - Table-driven IEEE 802.3 CRC32 with both single-buffer `crc32()` and constant-RAM streaming `createCrc32()` plus `crc32String()` for journal record checksums.
3. **OPFS Staging Layer (`src/storage/opfs.js`):**
   - Uses `FileSystemSyncAccessHandle` inside the dedicated Engine Worker under `dloader-staging/<jobId>/`:
     - **Range downloads:** single preallocated `payload.bin`, written at exact byte offsets (`truncate` → `write` → `flush`).
     - **Segment downloads (HLS/DASH):** one file per segment (`seg_000000.bin`, etc.), written atomically (`truncate(0)` → `write` → `flush` → `close`).
   - Supports bounded streaming reads (`streamReadRange` / `streamReadSegment`, default 256 KB slices), `inspectJobFiles()` for OPFS-backed journal reconstruction, and `getStagedFile()` for zero-RAM-copy disk-backed `File` handoff.
4. **Versioned IndexedDB Journal with Rolling Backup (`src/storage/journal.js`):**
   - Database `dloader_journal` (`schemaVersion: 1`) with two object stores:
     - `jobs`: primary job record per ID containing source descriptor, total size, resumable flag, validators (`contentLength`, `etag`, `lastModified`, `digest`), chunk table (`index`, `offset`, `length`, `state`, `attempts`, `crc32`, `filename`, `updatedAt`), job state, error code/message, timestamps, `speedLimitBps`, `connections`, monotonic `seq`, and `recordCrc32`.
     - `jobs_backup`: rolling second copy written in a separate `durability: 'strict'` transaction after the primary commit succeeds.
   - All chunk commits use `db.transaction(..., 'readwrite', { durability: 'strict' })` serialized per job ID.
5. **Single Enforced Write-Order Path & Recovery Primitives (`src/storage/durable-store.js`):**
   - `DurableJobStore.commitChunk()` is the **sole code path** allowed to mark a chunk `done`, strictly enforcing:
     1. Write bytes to OPFS (`SyncAccessHandle.write`)
     2. `handle.flush()`
     3. Compute CRC32 over the exact bytes flushed
     4. Commit strict IndexedDB journal record (`jobs` + rolling `jobs_backup`)
   - `loadOrRecoverJob()` degrades gracefully on corruption: `primary (CRC-verified)` → `rolling backup (CRC-verified, heals primary)` → `size-based rebuild from OPFS files` (marks all discovered chunks `unverified`, never trusting unverified bytes and never losing everything).
   - `verifyTail(jobId)` re-reads and CRC-checks the most recently updated `done` chunks plus any `downloading`/`unverified` chunks in 256 KB streaming slices, downgrading mismatches to `pending`.
   - `verifyAll(jobId)` performs a full streaming CRC32 pass over every chunk in order in constant RAM, verifying total byte length and downgrading any corrupt chunk to `pending`.

---

## 2. OPFS Layout Justification

- **Why one preallocated `payload.bin` for Range downloads?**
  - Multi-GB files split into 4–8 MB chunks would otherwise create 1,000+ separate files for an 8 GB video, adding directory-entry overhead and requiring an expensive copy-concatenation pass (doubling peak disk usage to 16 GB) before browser handoff.
  - Preallocating `payload.bin` with `truncate(totalSize)` reserves space early (exposing `disk_full` / `quota_exceeded` up front), allows parallel workers to write chunks at arbitrary offsets without coordination, and enables O(1) zero-RAM-copy handoff via `FileHandle.getFile()` → `URL.createObjectURL(file)` → `chrome.downloads.download()`.
- **Why one file per segment (`seg_000000.bin`) for HLS/DASH?**
  - HLS and DASH segments have variable byte lengths that are unknown until each segment is fetched (or decrypted for AES-128). Storing one file per segment eliminates offset shifting, allows out-of-order parallel downloads to commit cleanly, and enables exact segment-level resume where only missing/invalidated segments are re-fetched.

---

## 3. Verification Results

### 3.1 CI & Crash-Injection Unit Tests (`npm run ci`)
- `npm run lint` (`eslint .`) → **0 errors, 0 warnings**
- `npm run typecheck` (`tsc --noEmit` with `checkJs: true` over `src/shared/errors.js`, `src/storage/*.js`, and Phase 1 modules) → **0 errors**
- `npm test` → **16/16 unit tests PASSED** + **11/11 testserver self-tests PASSED**, including 7 crash-injection tests in `tests/durable-storage.test.mjs` (using `fake-indexeddb` + a dirty/durable split OPFS simulator):
  1. Out-of-order range chunk commits + `verifyTail` + streaming `verifyAll` asserting max read buffer `<= 16 KB`.
  2. Simulated power cut between OPFS `write()` and `flush()` → chunk stays `pending`, never falsely `done`.
  3. Simulated crash between `flush()` and IndexedDB commit → chunk stays `pending`; retry succeeds and passes `verifyAll`.
  4. Half-written tail chunk & mid-file bit-flip on disk → `verifyTail` and `verifyAll` detect CRC32 mismatch and downgrade exact chunks to `pending`.
  5. Corrupted primary `jobs` record → seamlessly recovers from rolling `jobs_backup` and heals primary.
  6. Double corruption (both `jobs` and `jobs_backup` corrupted) → rebuilds best-effort journal from OPFS files for both `range` and `segments` layouts with chunks marked `unverified`.
  7. Pre-flight `quota_exceeded`, `disk_full`, and mid-write `QuotaExceededError` → throws typed `DloaderError` and preserves non-done chunk state.

### 3.2 Real Cross-Browser Proof (`node tests/browser-storage-probe.mjs`)
Executed inside the built `0.1.0` extension's dedicated `engine.worker.js` on **both real Chromium 159 and real Firefox 159**, writing out-of-order range chunks + segment files via real `FileSystemSyncAccessHandle` + strict IndexedDB, **closing the browser completely, relaunching the same persistent profile**, and verifying `verifyTail`, `verifyAll`, and `getStagedFile()`:

```text
CHROMIUM OPFS+IDB RESTART PROBE PASSED: {"persist":{"supported":false,"persisted":false},"stagedFileSize":131072,"tailOk":true,"rangeOk":true,"segsOk":true}
FIREFOX  OPFS+IDB RESTART PROBE PASSED: {"persist":{"supported":true,"persisted":true},"stagedFileSize":131072,"tailOk":true,"rangeOk":true,"segsOk":true}
```

- **Cross-browser observation:** In Chromium, `navigator.storage.persist()` is exposed on Window contexts (`offscreen.html` / `manager.html`, where `host-bridge.js` calls it) rather than `WorkerGlobalScope`, whereas Firefox exposes it in both. Both browsers persisted OPFS `SyncAccessHandle` writes and strict IndexedDB records cleanly across full browser restart.
- **Not tested on this machine:** Flatpak Firefox (`org.mozilla.firefox 158.0`) — Playwright Firefox `159.0` was tested.

---

## 4. What Is Still Weak / Next Steps

1. **Not yet wired to live downloads:** Phase 2 builds and proves the durable storage layer in isolation (no networking). Phase 3 connects direct Range downloads to `DurableJobStore`, and Phase 4 connects HLS/DASH segment downloads.
2. **Temporary probe RPC (`STORAGE_SELF_TEST`):** Kept clean and harmless in `worker.js`/`host-bridge.js` for automated browser storage regression checks; can be kept behind test harness usage or removed once Phase 3–4 chaos suites cover full end-to-end durability.
3. **Companion note:** `companion/` remains untouched and disabled by default (`companion_enabled: false`).

---

## 5. Decisions Needed Before Phase 3

- **No new dependencies or manifest permissions are needed for Phase 3** (Range chunk engine, state machine, token-bucket speed limiter, streaming CRC/digest verification, and OPFS `File` → Blob URL handoff all use standard Web/Extension APIs already present).
- Ready to proceed to **Phase 3 (Range chunk engine for direct files)** on your go-ahead.
