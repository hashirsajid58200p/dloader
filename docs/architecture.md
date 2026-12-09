# Dloader Architecture (Reliability Path)

This document explains the crash-only browser engine in plain language: the journal, write ordering, state machine, and recovery pass. The optional companion daemon (`companion_enabled`, default **off**) is outside this path.

---

## 1. Where Work Runs

| Piece | Chrome / Brave / Edge | Firefox 128+ |
| :--- | :--- | :--- |
| Background | Service worker | Background script |
| Engine host | Offscreen document (`offscreen.html`) | Persistent Manager tab (`manager.html`) |
| Download worker | Dedicated `engine.worker.js` | Same |
| Durable truth | OPFS + IndexedDB in the engine host | Same |

Only one host is the leader at a time (Web Locks). Heartbeats let the background script notice a dead host and respawn it; a respawn is just another resume.

---

## 2. The Journal (IndexedDB)

Every unfinished job has one journal record: source descriptor, validators (size / ETag / Last-Modified), chunk table, state, error code, speed/connection settings, timestamps.

- Layout `range`: fixed-size byte chunks into one preallocated OPFS file.
- Layout `segments`: one OPFS file per HLS/DASH/split segment (plus assembled output).

A rolling backup copy of the journal exists. If the main record is unreadable, recovery rebuilds a best-effort journal from OPFS sizes and marks affected chunks unverified — never “lose everything silently.”

---

## 3. Write Ordering (Non-Negotiable)

A chunk is marked `done` in **one** place (`DurableJobStore.commitChunk`):

1. Write bytes into OPFS  
2. `flush()`  
3. CRC32 of what was written  
4. IndexedDB commit with `durability: "strict"`

If the process dies between any of those steps, the journal never claims the chunk is done. On reopen, unfinished tails are re-verified or re-fetched.

Nothing holds a whole multi‑GB file in RAM; handoff uses an OPFS `File` / streamed assembly.

---

## 4. State Machine

Allowed states: `queued` → `downloading` → (`paused` | `waiting_network` | `needs_refresh`) → `verifying` → `assembling` → `handoff` → `done`, or `failed(reason)`.

Illegal transitions throw. Typed errors (`url_expired`, `validator_changed`, `quota_exceeded`, `network_offline`, …) stay visible in the UI with a suggested action.

---

## 5. Recovery Pass

Runs on `runtime.onStartup`, `onInstalled`, and engine-host respawn:

1. List unfinished jobs from durable storage.  
2. `verifyTail` near the crash boundary.  
3. Normalize orphans that were `downloading` → `paused` (or `waiting_network`) with `recovered`.  
4. Detect `final_file_missing` for “done” jobs whose Downloads file was deleted.  
5. Show a recovery banner (Resume all / dismiss). Optional `auto_resume_recovered`.

DNR session header rules are cleared and re-registered on every resume (they do not survive browser restart).

---

## 6. Engines

- **Range** (`range-engine.js`): parallel Range GETs for direct files, `If-Range`, 429/503 Retry-After, stall watchdog, honest non-resumable mode when the server has no Range.  
- **Segment** (`segment-engine.js`): HLS (incl. AES-128), DASH SegmentTemplate/List/Base, YouTube-style split A/V — same journal rules per segment.  
- **Assembler** (`assembler.js`): constant-RAM mux/remux via MediaBunny `StreamTarget`, with raw `.ts` / video-track fallback if mux fails.

---

## 7. UI as a View of the Journal

Manager and popup read `job_<id>` records. Chunk maps and speed graphs are telemetry derived from the journal / progress snapshots — not a second source of truth.

Further detail: phase reports under `docs/phases/`, chaos under `bench/results/`, power-loss protocol under `docs/testing/POWER_LOSS.md`.
