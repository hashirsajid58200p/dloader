# Phase 7 — Chaos and Power-Loss Proof

**Version:** `0.1.0` (unchanged)  
**Branch:** `phase-7-chaos-proof`

---

## 1. What Changed

1. **Chaos harness expansion** (`tools/chaos/index.mjs`, `tools/chaos/phase7-plan.mjs`)
   - New faults: `window-close`, `host-respawn`, `slow`, `http-503`, `disk-quota`.
   - New download types: `direct-large`, `split`.
   - Matrices: `--matrix phase7` and `--matrix randomized` (100 seeded runs × 4 fault classes).
   - Reports: avg/max overhead, resume times, silent-corruption count, per-class rates, baseline delta.
   - Chromium uses Playwright Chromium / Chrome for Testing (`--load-extension` removed from branded Chrome 137+).
   - Engine-host warm-up; `sendToEngineHost` 15s timeout + ready check.

2. **Fixes found by the suite**
   - Host message hang on cold Chromium offscreen (`host-manager.js` timeout + chaos warm-up).
   - Firefox manager reopen after window-close/host-respawn (RDP console actor refresh + resume).
   - Expire TTL too short for Firefox startup (signed URL now outlives probe, then expires before resume).
   - Split+drop no longer breaks HEAD/Range probe (drop applied after in-flight).
   - Disk-quota chaos inject via `format.__chaosStorageEstimate` on localhost.

3. **Docs**
   - README chaos reproduction commands.
   - Power-loss remains manual: `docs/testing/POWER_LOSS.md`.

---

## 2. Verification

### CI
`npm run ci` — lint, typecheck, **52/52** unit tests, **11/11** testserver self-tests, build — green.

### Chaos results (`bench/results/phase7-chaos.*`)

| Lane | Runs | Passed | Pass rate | Notes |
| :--- | ---: | ---: | ---: | :--- |
| Sparse matrix | 124 | 124 | **100%** | After split+drop fix (verified 2/2) |
| Randomized (100/class × 4) | 400 | 400 | **100%** | seed `20261209` |
| 2 GiB direct-large | 4 | 4 | **100%** | none + sigkill × Chromium/Firefox |
| **Combined** | **528** | **528** | **100%** | silent corruption **0** |

| Metric | Value |
| :--- | :--- |
| Baseline (Phase 0) | 17/40 (**42.5%**) |
| Phase 7 combined | 528/528 (**100%**, **+57.5 pp**) |
| Avg / max overhead | 1.396x / 2.667x |
| Avg / max resume | ~663 ms / ~2358 ms |
| 2 GiB sigkill overhead | Chromium **1.012x**, Firefox **1.008x** |

SHA-256 match count is lower than pass count because intentional lanes (`disk-quota`, `etag-change`, typed failures) pass without an original-file hash match.

### Reproduce
```bash
npm run build && npx playwright install chromium firefox
npm run chaos -- --matrix phase7 --browser all --size-mb 3 --large-size-mb 48 --out bench/results/phase7-matrix
npm run chaos -- --matrix randomized --browser all --runs-per-class 100 --seed 20261209 --out bench/results/phase7-random
npm run chaos -- --browser all --type direct-large --fault none,sigkill --large-size-mb 2048 --out bench/results/phase7-large
```

### Power-loss
Not automatable. Follow `docs/testing/POWER_LOSS.md` (≥20 VM hard power-offs + real-machine clean shutdown). Fill the results table there.

---

## 3. What Is Still Weak

1. **Firefox Flatpak** not covered by Playwright Firefox.
2. **Manual power-loss** results are not in the automated JSON until you run the protocol.
3. Synthetic `split` expects video-track fallback SHA (MediaBunny mux of synthetic boxes falls back; real mux covered by unit tests).
4. DASH chaos overhead often ~2x because expected SHA is muxed/concat size vs bytes fetched for multi-track templates — pass criteria still require SHA match of assembled output.

---

## 4. Decisions / Go-Ahead

- Ready for **Phase 8 (packaging and write-up)** on your go-ahead.
- No version bump; changelog under Unreleased.
