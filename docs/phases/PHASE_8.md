# Phase 8 — Packaging and Write-Up

**Version:** `0.1.0` (unchanged)  
**Branch:** `phase-8-packaging`

---

## 1. What Changed

1. **README rewritten problem-first** — failure modes of existing downloaders, exact reliability promise, Phase 7 benchmark table (528/528 vs 42.5% baseline), 60-second kill/reopen demo, honest limits, chaos reproduce commands.  
2. **`docs/architecture.md`** — journal, write ordering, state machine, recovery pass, engines, UI-as-view.  
3. **`docs/browsers.md`** — Chromium / Firefox verified via Phase 7; Brave/Edge/Flatpak/Snap called out as not separately automated.  
4. **`docs/store-build.md`** — sketch of what `STORE_BUILD=1` would compile out later; flag remains **off** / unused for feature stripping.  
5. **This report** — known limitations + release checklist.

No runtime behavior changes; no version bump; companion still default-off.

---

## 2. Verification

- `npm run ci` — run after docs land (lint / typecheck / 52 tests / build).  
- Docs are cross-linked from README; Phase 7 numbers match `bench/results/phase7-chaos.md`.  
- `STORE_BUILD` still defaults false (`scripts/build.mjs`).

---

## 3. Known Limitations

1. Brave / Edge / Flatpak Firefox not in the automated chaos matrix.  
2. Real power-loss mid-`fsync` still manual (`docs/testing/POWER_LOSS.md`).  
3. `STORE_BUILD` is a sketch only — does not yet strip extractors/companion.  
4. Live HLS and Range-less servers are honest best-effort / non-resumable, not IDM-identical.  
5. Synthetic split chaos expects video-track fallback SHA; real mux covered by unit tests.  
6. AMO / Chrome Web Store packaging, signing, and listing copy are out of scope for this phase.

---

## 4. Release Checklist (When You Cut a Version)

Use this when you explicitly ask to cut a release (version bumps are **not** automatic):

- [ ] `npm run ci` green on the release commit  
- [ ] Chaos smoke: `npm run chaos -- --matrix phase7 --browser all --size-mb 3` (or cite latest `phase7-chaos`)  
- [ ] Optional: one 2 GiB `sigkill` per browser  
- [ ] Optional: fill POWER_LOSS table (≥20 VM cuts)  
- [ ] Spot-check Brave and/or Edge load of `dist/chrome/`  
- [ ] Spot-check Firefox permanent install (not only temporary add-on) if distributing  
- [ ] CHANGELOG: move Unreleased bullets into `## x.y.z`  
- [ ] Tag + attach `dist/chrome/` zip + `dist/dloader-x.y.z-firefox.zip`  
- [ ] Confirm `companion_enabled` default remains `false` unless intentionally changed  
- [ ] Confirm `STORE_BUILD` still off unless store submission is the goal  

---

## 5. Decisions / Done for This Track

Phase 0–8 documentation and reliability implementation for **v0 (`0.1.0`)** are complete pending your power-loss runs and any store packaging work. Say when to cut a version or start store stripping behind `STORE_BUILD`.
