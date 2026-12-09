<p align="center">
  <img src="./images/logo.png" width="84" height="84" alt="Dloader mascot logo" />
</p>

<h1 align="center">Dloader</h1>

<p align="center">
  A Manifest V3 video/audio downloader for Chrome, Brave, Edge, and Firefox 128+ that is built for one thing: <strong>crash-only reliability inside the browser</strong> — no companion required on the reliability path.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.1.0-F05818?style=flat-square" alt="Version 0.1.0" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-10B981?style=flat-square" alt="License MIT" /></a>
  <img src="https://img.shields.io/badge/Manifest-V3-2563EB?style=flat-square" alt="Manifest V3" />
  <img src="https://img.shields.io/badge/Chaos-528%2F528-10B981?style=flat-square" alt="Chaos 528/528" />
  <img src="https://img.shields.io/badge/Telemetry-Zero-111112?style=flat-square" alt="Zero Telemetry" />
</p>

---

## The Problem

Most browser downloaders and “save video” extensions fail the same way when things go wrong:

- A dropped connection or closed tab **restarts from zero**
- A crash leaves a **corrupt file marked complete**
- Half-finished work lives only in memory and **disappears**
- Failures show up as a generic “failed” with no usable next step

Desktop tools like IDM get pause/resume right, but they are not a plain extension and are weak across OSes. Dloader aims at IDM-grade behavior **inside** Chrome/Firefox, with all durable truth on disk (OPFS + IndexedDB).

---

## The Promise (Exact)

1. A download **never** produces a corrupt file that is reported as complete.  
2. If the network drops, the browser is closed, the browser crashes, or the machine loses power, **finished chunks are not lost**. On reopen the job continues from the last durable boundary (at worst the in-flight chunk is repeated) — never from zero unless the server file really changed, and then the reason is shown.  
3. **Nothing is silently wrong.** Every failure has a typed reason and a suggested action; every job is in a named state.

An extension cannot download while the browser is closed. That is expected. The promise is **stops cleanly, resumes exactly**.

---

## Phase 7 Benchmark (vs Phase 0 Baseline)

| Suite | Runs | Passed | Pass rate | Silent corruption |
| :--- | ---: | ---: | ---: | ---: |
| Phase 0 baseline (pre-rewrite engine) | 40 | 17 | **42.5%** | (baseline failures) |
| Phase 7 combined (matrix + 400 randomized + 2 GiB) | 528 | 528 | **100%** | **0** |

| Lane | Result |
| :--- | :--- |
| Sparse matrix (Chromium + Firefox × direct/HLS/AES/DASH/split + new faults) | 124/124 |
| Randomized ≥100 runs / fault class (crash, network, server, constraint) | 400/400 |
| 2 GiB direct `none` + `sigkill` | 4/4 (kill overhead ~1.01×) |

Full tables: [`bench/results/phase7-chaos.md`](./bench/results/phase7-chaos.md). Architecture: [`docs/architecture.md`](./docs/architecture.md). Browsers: [`docs/browsers.md`](./docs/browsers.md).

---

## 60-Second Demo

1. `npm run build` → load `dist/chrome/` (or the Firefox zip).  
2. Start `tools/testserver` (or any large Range-capable file) and begin a download in the Manager.  
3. Mid-progress: kill the browser (`SIGKILL` or Force Quit).  
4. Reopen the browser, open Dloader Manager → recovery banner → **Resume**.  
5. When complete, compare SHA-256 to the server’s expected hash — they match; progress did not reset to 0%.

Automate the same idea: `npm run chaos -- --browser chromium --type direct --fault sigkill --size-mb 8`.

---

## Honest Limits

- **No download while the browser is closed** — resume on next open.  
- **Servers without `Range`** — download still works, marked non-resumable up front.  
- **Live HLS** (no `ENDLIST`) — best-effort capture, not the same resume model as VOD.  
- **Incognito** — ephemeral storage; warned in UI; not durable across window close.  
- **DRM** (Widevine / PlayReady / FairPlay / SAMPLE-AES / CENC) — detected and **refused**, never circumvented.  
- **Companion daemon** — optional, default **off**, not on the reliability path (`companion_enabled`).

---

## Screenshots

| Detected Formats | Active Queue |
| :---: | :---: |
| <img src="./docs/screenshots/popup-videos-dark.png" width="320" alt="Dloader format picker" /> | <img src="./docs/screenshots/popup-queue-dark.png" width="320" alt="Dloader queue" /> |

| Settings | Download Manager |
| :---: | :---: |
| <img src="./docs/screenshots/popup-settings-light.png" width="320" alt="Dloader settings" /> | <img src="./docs/screenshots/download-manager.png" alt="Dloader manager" /> |

---

## Quick Start

```bash
npm install
npm run build
```

- **Chrome / Brave / Edge:** `chrome://extensions` → Developer mode → Load unpacked → `dist/chrome/`  
- **Firefox:** `about:debugging#/runtime/this-firefox` → Load Temporary Add-on → `dist/dloader-0.1.0-firefox.zip`  
  (`DLOADER_FIREFOX_OUT=/path/to/out.zip` overrides the zip path.)

Optional companion (not required for the reliability promise): `./companion/install.sh` or `companion\install.bat`.

### Reproduce chaos numbers

```bash
npx playwright install chromium firefox   # Chrome for Testing / Playwright Firefox
npm run chaos -- --matrix phase7 --browser all --out bench/results/phase7-matrix
npm run chaos -- --matrix randomized --browser all --runs-per-class 100 --seed 20261209 \
  --out bench/results/phase7-random
```

Hard power-loss (VM / real machine): [`docs/testing/POWER_LOSS.md`](./docs/testing/POWER_LOSS.md).

---

## Docs Map

| Doc | Contents |
| :--- | :--- |
| [`docs/architecture.md`](./docs/architecture.md) | Journal, write order, state machine, recovery |
| [`docs/browsers.md`](./docs/browsers.md) | What is verified on which browser |
| [`docs/store-build.md`](./docs/store-build.md) | `STORE_BUILD` sketch (flag off) |
| [`docs/testing/POWER_LOSS.md`](./docs/testing/POWER_LOSS.md) | Manual power-cut protocol |
| [`docs/phases/`](./docs/phases/) | Phase 0–8 reports |
| [`SECURITY.md`](./SECURITY.md) | Local-first privacy |

---

## License

Released under the [MIT License](./LICENSE) — Copyright (c) 2026 Hashir Sajid.
