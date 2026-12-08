# Changelog

All notable changes to Dloader are documented in this file.

## Unreleased

- Reset extension and package version to `0.1.0` across manifests, build scripts, UI, and documentation.
- Added zero-dependency deterministic HTTP/HLS/DASH fault-injecting test server (`tools/testserver/`) with 11 passing self-tests.
- Added Chromium and Firefox chaos test harness (`tools/chaos/`) with killable proxy and Firefox RDP loader (`npm run chaos`).
- Recorded baseline chaos benchmark results (`bench/results/baseline.json` and `bench/results/baseline.md`: 17/40 passed, 42.5%).
- Added architecture audit map (`docs/phases/PHASE_0.md`) and manual/VM hard power-loss test protocol (`docs/testing/POWER_LOSS.md`).
