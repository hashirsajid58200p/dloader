<p align="center">
  <img src="./images/logo.png" width="88" height="88" alt="Dloader mascot logo" />
</p>

<h1 align="center">Dloader</h1>

<p align="center">
  <strong>A crash-only Manifest V3 video and audio downloader for Chrome, Brave, Edge, and Firefox 128+.</strong><br />
  Downloads direct files, HLS, DASH, and split A/V streams inside the browser with OPFS staging and IndexedDB journaling so interrupted jobs resume from the last verified chunk.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.1.0-F05818?style=flat-square" alt="Version 0.1.0" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-10B981?style=flat-square" alt="License MIT" /></a>
  <img src="https://img.shields.io/badge/Manifest-V3-2563EB?style=flat-square" alt="Manifest V3" />
  <img src="https://img.shields.io/badge/Chaos-528%2F528-10B981?style=flat-square" alt="Chaos 528/528" />
  <img src="https://img.shields.io/badge/Privacy-100%25%20Local-16A34A?style=flat-square" alt="100% Local" />
</p>

<p align="center">
  <a href="https://www.patreon.com/c/HashirSajid"><img src="https://img.shields.io/badge/Patreon-Tip%20Me%20%2F%20Support%20My%20Work-FF424D?style=for-the-badge&logo=patreon&logoColor=white" alt="Support on Patreon" /></a>
  <a href="https://x.com/hs58200p"><img src="https://img.shields.io/badge/X-%40hs58200p-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow on X" /></a>
  <a href="https://discord.com/users/1348037205976940547"><img src="https://img.shields.io/badge/Discord-hashirsajid58200p-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Connect on Discord" /></a>
  <a href="https://github.com/hashirsajid58200p"><img src="https://img.shields.io/badge/GitHub-More%20Projects-181717?style=for-the-badge&logo=github&logoColor=white" alt="More on GitHub" /></a>
</p>

> **Dloader is 100% free and open source under the MIT License.** If it saves a large download from restarting, leave a star or **[tip me on Patreon](https://www.patreon.com/c/HashirSajid)** to support ongoing development.

---

## Preview

| Detected Formats | Active Queue |
| :---: | :---: |
| <img src="./docs/screenshots/popup-videos-dark.png" width="320" alt="Dloader popup showing detected video and audio formats" /> | <img src="./docs/screenshots/popup-queue-dark.png" width="320" alt="Dloader popup queue showing live job state and controls" /> |
| *SD to 4K UHD and MP3 formats detected on the active tab* | *Live queue progress, speed, and pause/resume controls* |

| Settings | Download Manager |
| :---: | :---: |
| <img src="./docs/screenshots/popup-settings-light.png" width="320" alt="Dloader settings panel in light theme" /> | <img src="./docs/screenshots/download-manager.png" alt="Dloader Download Manager with chunk map and speed graph" /> |
| *Thread limits, speed caps, recovery, and optional companion toggle* | *IDM-style Manager with segmented chunk map and live throughput graph* |

---

## Why Existing Downloaders Break

Most browser video downloaders fail in predictable ways during long transfers:

- A dropped Wi-Fi connection or closed tab **restarts the download from 0%**.
- A browser crash leaves a **truncated or corrupt file marked complete**.
- Partial chunks stay in memory and **vanish on service worker sleep or restart**.
- Failures show a generic "Failed" label with **nothing actionable for the user**.

Desktop tools like IDM handle pause and resume well, yet they live outside the browser as platform-specific binaries. Dloader puts deterministic disk-backed recovery directly inside Chrome and Firefox using OPFS and IndexedDB, with zero external companion required on the reliability path.

---

## The Reliability Promise

1. **Zero silent corruption:** A chunk is marked `done` only after OPFS write, `flush()`, CRC32 verification, and a strict IndexedDB journal commit (`durability: "strict"`).
2. **Exact resume after drops or crashes:** If the network disconnects, the browser closes, or the process receives `SIGKILL`, finished chunks stay on disk. On reopen, Dloader verifies the crash tail and resumes from the last committed boundary.
3. **Visible failure reasons:** Expired CDN links (`url_expired`), changed server files (`validator_changed`), missing `Range` support (`server_no_range`), and quota limits (`quota_exceeded`) surface in the UI with a direct recovery action.

An extension cannot download while the browser itself is closed. When you reopen the browser, your partial data is intact and ready to finish.

---

## Phase 7 Benchmark (vs Phase 0 Baseline)

Automated chaos runs compare the pre-rewrite Phase 0 baseline against the Phase 7 crash-only engine across Chromium and Firefox 128+:

| Suite | Runs | Passed | Pass rate | Silent corruption |
| :--- | ---: | ---: | ---: | ---: |
| Phase 0 baseline (pre-rewrite engine) | 40 | 17 | **42.5%** | (baseline failures) |
| Phase 7 combined (matrix + 400 randomized + 2 GiB) | 528 | 528 | **100%** | **0** |

| Lane | Result |
| :--- | :--- |
| Sparse matrix (Chromium + Firefox × direct/HLS/AES/DASH/split + faults) | 124/124 |
| Randomized (≥100 runs per fault class: crash, network, server, constraint) | 400/400 |
| 2 GiB direct (`none` + `sigkill`) | 4/4 (max kill overhead 1.012×) |

Full tables: [`bench/results/phase7-chaos.md`](./bench/results/phase7-chaos.md) · Architecture: [`docs/architecture.md`](./docs/architecture.md) · Browser verification matrix: [`docs/browsers.md`](./docs/browsers.md).

---

## What Dloader Handles

- **Parallel Range Engine:** Splits direct files into concurrent byte-range chunks with `If-Range` and `ETag` validation, `429`/`503` `Retry-After` backoff, a 6-second stall watchdog, and automatic `waiting_network` recovery.
- **HLS, DASH &amp; Split A/V Streams:** Parses HLS playlists (including AES-128 key rotation, `EXT-X-MAP`, and `EXT-X-BYTERANGE`), DASH `SegmentTemplate`/`SegmentTimeline`/`SegmentList`/`SegmentBase`, and split video+audio streams under the same per-segment journal.
- **Constant-RAM Assembly:** Streams finished segments from OPFS through MediaBunny (`StreamTarget`) into a single `.mp4` or `.mp3` without loading multi-gigabyte files into RAM, falling back safely to raw `.ts` or video-track output with a visible warning if muxing fails.
- **Expired URL Refresh:** Persists cookie-free source descriptors so a job that hits `403`/`410` mid-transfer refreshes its CDN link and finishes remaining chunks without throwing away completed gigabytes (unless the server validator changed).
- **IDM-Style Manager &amp; Popup:** Shows per-job segmented chunk maps backed directly by the journal, live and 5-second persisted speed graphs, per-job speed and connection caps, startup recovery banners, and compact popup queue controls.
- **Optional Companion Daemon (`companion_enabled`, default off):** Adds an optional local Python bridge (`127.0.0.1:47921` or native messaging) for `yt-dlp` / `ffmpeg` workflows when you explicitly turn it on.

---

## Permissions Explained

Dloader runs locally with zero telemetry and requests only the permissions required for media detection, chunked staging, and Downloads handoff:

| Permission | Why It Is Needed |
| :--- | :--- |
| `storage` &amp; `unlimitedStorage` | Stores settings, IndexedDB crash journals, and multi-gigabyte OPFS temporary files locally. |
| `tabs` &amp; `scripting` | Inspects the active tab when opened, injects page media-detection hooks, and opens the Dloader Manager. |
| `downloads` | Passes assembled OPFS files into your browser Downloads folder and detects missing completed files. |
| `webRequest` (+ `webRequestBlocking` on Firefox) | Detects streaming manifests and attaches required `Referer`/`Origin` headers to Firefox worker media requests. |
| `declarativeNetRequest` &amp; `declarativeNetRequestWithHostAccess` | Registers temporary session-only header rules for media CDN hosts during active downloads. |
| `offscreen` (Chrome / Chromium) | Hosts the OPFS/IndexedDB download engine worker in Chromium MV3. |
| `notifications` &amp; `nativeMessaging` | Optional completion/refresh alerts and opt-in local companion bridge (disabled by default). |
| `<all_urls>` (`http://*/*` &amp; `https://*/*` on Firefox) | Allows media capture and range/segment fetching across websites and CDNs you visit. |

Full policies: [Privacy Policy](./PRIVACY.md) · [Security Policy](./SECURITY.md)

---

## Honest Limits

- **Browser must be open to download:** Jobs pause cleanly when the browser exits and resume when you reopen it.
- **Servers without `Range` support:** Dloader still downloads the file and marks the job non-resumable up front.
- **Live HLS (no `ENDLIST`):** Treated as best-effort live capture rather than deterministic VOD resume.
- **Incognito / Private windows:** Browser storage in private sessions is ephemeral; warned in the UI and cleared when the private window closes.
- **DRM protection:** Widevine, PlayReady, FairPlay, `SAMPLE-AES`, and `CENC` streams are detected and refused.
- **Verified browsers:** Automated Phase 7 chaos covers Chromium and Firefox 128+; Brave and Edge share the Chromium MV3 path as unverified siblings (`docs/browsers.md`).

---

## Build From Source

Requires **Node.js 20+** and **npm 10+**:

```bash
git clone https://github.com/hashirsajid58200p/dloader.git
cd dloader
npm ci
npm run build
```

- **Chrome / Brave / Edge:** Open `chrome://extensions` → enable **Developer mode** → **Load unpacked** → `dist/chrome/`
- **Firefox 128+:** Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → `dist/dloader-0.1.0-firefox.zip` (`DLOADER_FIREFOX_OUT=/path/to/out.zip` overrides the zip path)

Run checks and reproduce the chaos suite:

```bash
npm run ci                                # lint + typecheck + unit tests + build
npx playwright install chromium firefox   # once, for browser automation
npm run chaos -- --browser chromium --type direct --fault sigkill --size-mb 8
npm run chaos -- --matrix phase7 --browser all --out bench/results/phase7-matrix
```

### 60-Second Crash Demo

1. Build and load `dist/chrome/` (or `dist/dloader-0.1.0-firefox.zip`).
2. Start `tools/testserver` or pick any large Range-capable download in the Manager.
3. Mid-transfer, force-kill the browser (`SIGKILL` / Force Quit).
4. Reopen the browser, open Dloader Manager, and click **Resume** on the recovery banner.
5. Verify the completed file SHA-256 matches the server hash while progress resumed from the saved chunk boundary.

Hard VM power-loss protocol: [`docs/testing/POWER_LOSS.md`](./docs/testing/POWER_LOSS.md). Optional companion install: `./companion/install.sh` or `companion\install.bat`.

---

## Docs Map

| Doc | Contents |
| :--- | :--- |
| [`docs/architecture.md`](./docs/architecture.md) | Journal, write ordering, state machine, recovery pass |
| [`docs/browsers.md`](./docs/browsers.md) | Browser verification status and known gaps |
| [`docs/store-build.md`](./docs/store-build.md) | `STORE_BUILD` sketch (flag currently off) |
| [`docs/testing/POWER_LOSS.md`](./docs/testing/POWER_LOSS.md) | Manual VM power-cut test protocol |
| [`docs/phases/`](./docs/phases/) | Phase 0–8 engineering reports |
| [`PRIVACY.md`](./PRIVACY.md) | Local-only data and permission disclosures |
| [`SECURITY.md`](./SECURITY.md) | Loopback companion hardening and vulnerability reporting |

---

## Support &amp; Follow

<p align="center">
  If Dloader helps you avoid broken or restarted downloads, consider supporting development or following for updates and other open-source tools:
</p>

<p align="center">
  <a href="https://www.patreon.com/c/HashirSajid"><img src="https://img.shields.io/badge/Tip%20Me-Patreon-FF424D?style=for-the-badge&logo=patreon&logoColor=white" alt="Tip me on Patreon" /></a>
  <a href="https://x.com/hs58200p"><img src="https://img.shields.io/badge/Follow%20on%20X-%40hs58200p-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow on X" /></a>
  <a href="https://discord.com/users/1348037205976940547"><img src="https://img.shields.io/badge/Discord-hashirsajid58200p-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Connect on Discord" /></a>
  <a href="https://github.com/hashirsajid58200p"><img src="https://img.shields.io/badge/GitHub-hashirsajid58200p-181717?style=for-the-badge&logo=github&logoColor=white" alt="Follow on GitHub" /></a>
</p>

---

## License

Released under the **[MIT License](./LICENSE)** — Copyright (c) 2026 Hashir Sajid.
