<p align="center">
  <img src="./images/logo.png" width="88" height="88" alt="Dloader mascot logo" />
</p>

<h1 align="center">Dloader</h1>

<p align="center">
  <strong>A crash-resilient Manifest V3 video and audio downloader for Chrome, Brave, Edge, and Firefox 128+.</strong><br />
  Downloads direct files, HLS, DASH, and split A/V streams inside the browser with OPFS staging, IndexedDB journaling, and post-assembly media verification so interrupted jobs resume cleanly and never save a silently broken file.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.1.0-F05818?style=flat-square" alt="Version 0.1.0" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-10B981?style=flat-square" alt="License MIT" /></a>
  <img src="https://img.shields.io/badge/Manifest-V3-2563EB?style=flat-square" alt="Manifest V3" />
  <img src="https://img.shields.io/badge/Privacy-100%25%20Local-16A34A?style=flat-square" alt="100% Local" />
</p>

<p align="center">
  <a href="https://www.patreon.com/c/HashirSajid"><img src="https://img.shields.io/badge/Patreon-Tip%20Me%20%2F%20Support%20My%20Work-FF424D?style=for-the-badge&logo=patreon&logoColor=white" alt="Support on Patreon" /></a>
  <a href="https://x.com/hs58200p"><img src="https://img.shields.io/badge/X-%40hs58200p-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow on X" /></a>
  <a href="https://discord.com/users/1348037205976940547"><img src="https://img.shields.io/badge/Discord-hashirsajid58200p-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Connect on Discord" /></a>
  <a href="https://github.com/hashirsajid58200p"><img src="https://img.shields.io/badge/GitHub-More%20Projects-181717?style=for-the-badge&logo=github&logoColor=white" alt="More on GitHub" /></a>
</p>

> **Responsible Use:** Only download content that you own or have the right to save. Dloader never bypasses DRM or access controls.  
> **100% free and open source under the MIT License.** If it saves a large download from restarting, leave a star or **[tip me on Patreon](https://www.patreon.com/c/HashirSajid)**.

---

## Preview

| Detected Formats | Active Queue |
| :---: | :---: |
| <img src="./docs/screenshots/popup-videos-dark.png" width="320" alt="Dloader popup showing detected video and audio formats" /> | <img src="./docs/screenshots/popup-queue-dark.png" width="320" alt="Dloader popup queue showing live job state and controls" /> |
| *Real detected resolutions, codecs, and original-first audio formats* | *Live queue progress, speed, and pause/resume controls* |

| Settings | Download Manager |
| :---: | :---: |
| <img src="./docs/screenshots/popup-settings-light.png" width="320" alt="Dloader settings panel in light theme" /> | <img src="./docs/screenshots/download-manager.png" alt="Dloader Download Manager with chunk map and speed graph" /> |
| *Thread limits, speed caps, parallel queue limit, and auto-resume toggle* | *IDM-style Manager with segmented chunk map, live speed graph, and rename/retry controls* |

---

## Why Existing Downloaders Break

Most browser video downloaders fail in predictable ways during long transfers:

- A dropped Wi-Fi connection or closed browser **restarts the download from 0%**.
- A truncated response, HTML error page, or browser crash leaves a **broken file marked complete**.
- Partial chunks stay in memory and **vanish on service worker sleep or restart**.
- Failures show a generic "Failed" label with **nothing actionable for the user**.

Dloader puts deterministic disk-backed recovery directly inside Chrome and Firefox using OPFS and IndexedDB — purely as a self-contained Manifest V3 browser extension with zero external desktop app required.

---

## The Reliability Promise

1. **No broken files marked complete:** Every part is flushed to OPFS, CRC32-verified, and committed to IndexedDB (`durability: "strict"`). Before handoff to browser Downloads, Dloader checks byte/segment counts, duration against the manifest, audio/video track integrity, and container structure — refusing HTML error pages, short responses, or mismatched `Content-Range` headers.
2. **Exact resume after drops or crashes:** Interrupted downloads auto-resume on browser reopen by default (configurable in Settings), while downloads you explicitly paused stay paused. Transfer overhead on Range-capable servers stays under 1.1× across restarts.
3. **Visible, actionable failure reasons:** Expired CDN links (`url_expired` → *"Open the video page to continue"*), changed server files (`validator_changed`), missing `Range` support (`server_no_range`), insufficient free space (`quota_exceeded`), and DRM protection (`drm_protected`) surface with a clear reason and a Copy Error Details action.

An extension cannot download while the browser itself is closed. When you reopen the browser, your verified partial data stays intact on disk and continues from the last committed boundary.

---

## Testing & Real-World Baseline

We track **both** real-world public media verification and local fault-injection testing separately:

- **Real-world baseline ([`docs/BASELINE.md`](./docs/BASELINE.md)):** Tested in real Chromium and Firefox against direct MP4/WebM, multi-bitrate HLS with separate audio, AES-128 HLS, DASH (`SegmentTemplate`, `SegmentList`, fMP4), live streams, and public video sites — verifying detection, exact qualities, playback (`ffprobe`/`ffmpeg`), and resume, while listing unsupported or DRM-gated sites honestly.
- **Local fixture chaos suite ([`bench/results/phase7-chaos.md`](./bench/results/phase7-chaos.md)):** Automated local test-server fault injection (service worker/process kills, network drops, `429`/`503` retries, `ETag` changes, disk quota limits) verifying zero silent corruption and exact SHA-256 parity across Chromium and Firefox 128+.

Architecture: [`docs/architecture.md`](./docs/architecture.md) · Store packaging: [`docs/store-build.md`](./docs/store-build.md) · Browser verification matrix: [`docs/browsers.md`](./docs/browsers.md).

---

## What Dloader Handles

- **Parallel Range Engine:** Splits direct files into concurrent byte-range chunks with `If-Range` and `ETag` validation, `Retry-After` / `429` / `5xx` exponential backoff with adaptive connection step-down, a stall watchdog, and automatic `waiting_network` recovery.
- **HLS, DASH &amp; Split A/V Streams:** Parses HLS playlists (including AES-128 key rotation, `EXT-X-MAP`, and `EXT-X-BYTERANGE`), DASH `SegmentTemplate`/`SegmentTimeline`/`SegmentList`/`SegmentBase`, and split video+audio streams under one per-segment journal.
- **Accurate Quality &amp; Honest Audio Options:** Shows only qualities that actually exist (exact resolution, frame rate, codec, and estimated size), offers original audio first, and labels converted MP3 options clearly without upsampling above the source bitrate.
- **Post-Assembly Verification &amp; Constant-RAM Muxing:** Streams completed segments from OPFS through MediaBunny (`StreamTarget`) into a single `.mp4`, `.webm`, or audio file without buffering gigabytes in RAM, and verifies the output before marking a job completed.
- **Expired URL Refresh:** Persists cookie-free source descriptors so a job that hits `403`/`410` mid-transfer refreshes its link and continues only when file size and validators match.
- **Full Download Manager:** Queue priority, parallel download limit, global &amp; per-job speed and connection caps, Pause All / Resume All, live speed graphs, thumbnails, rename before saving, Retry with preserved metadata, and Copy Error Details.

---

## Permissions Explained (Store Build)

Dloader runs locally with zero telemetry and requests only the permissions required for media detection, chunked staging, and Downloads handoff:

| Permission | Why It Is Needed |
| :--- | :--- |
| `storage` &amp; `unlimitedStorage` | Stores settings, IndexedDB crash journals, and multi-gigabyte OPFS temporary files locally. |
| `tabs` | Reads the active tab ID/URL when you open the popup to show detected media for that tab, and opens or focuses the Manager tab. |
| `downloads` | Passes verified, assembled OPFS files into your browser Downloads folder and detects missing completed files. |
| `webRequest` (+ `webRequestBlocking` on Firefox) | Detects direct media and streaming manifests (`.m3u8`, `.mpd`) and attaches required `Referer`/`Origin` headers to Firefox worker media requests. |
| `declarativeNetRequestWithHostAccess` (Chrome / Chromium) | Registers temporary session-only `Referer`/`Origin` header rules for media CDN hosts during active downloads. |
| `offscreen` (Chrome / Chromium) | Hosts the OPFS/IndexedDB download engine worker in Chromium MV3. |
| `notifications` | Optional local desktop notifications when downloads finish or require a link refresh. |
| `http://*/*` &amp; `https://*/*` | Allows media capture and range/segment fetching on standard HTTP/HTTPS websites and media CDNs you visit. |

Full policies: [Privacy Policy](./PRIVACY.md) · [Security Policy](./SECURITY.md) · [Store Build Spec](./docs/store-build.md)

---

## Honest Limits

- **Browser must be open to download:** Jobs pause cleanly when the browser exits and resume automatically when you reopen it. A close warning is shown where the browser allows it (for example when the Manager tab is open), not guaranteed in every window.
- **Clearing extension data or uninstalling:** Removing the extension or clearing its site data deletes partial downloads stored in OPFS and IndexedDB.
- **Servers without `Range` support:** Dloader still downloads the file and marks the job non-resumable up front.
- **Signed URLs &amp; changed files:** Expired links require refreshing from the source page; if the server replaced the file (`ETag`/`Content-Length` mismatch), Dloader refuses to splice mismatched parts.
- **Live HLS (no `ENDLIST`):** Treated as best-effort live capture; segments that age off a rolling live window cannot be recovered later.
- **Incognito / Private windows:** Browser storage in private sessions is ephemeral; warned in the UI and cleared when the private window closes.
- **DRM protection:** Widevine, PlayReady, FairPlay, `SAMPLE-AES`, and `CENC` streams are detected and refused.

---

## Build From Source

Requires **Node.js 20+** and **npm 10+**:

```bash
git clone https://github.com/hashirsajid58200p/dloader.git
cd dloader
npm ci
npm run build:store    # Store-compliant Chrome & Firefox zips (dist/store/)
```

- **Chrome / Brave / Edge:** Open `chrome://extensions` → enable **Developer mode** → **Load unpacked** → `dist/store/chrome/`
- **Firefox 128+:** Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → `dist/store/dloader-0.1.0-firefox-store.zip`

Run checks and local fault-injection tests:

```bash
npm run ci                                # lint + typecheck + unit tests + dev build
npm run build:store                       # compile-time stripped store zips
npx playwright install chromium firefox   # once, for browser automation
npm run chaos -- --browser chromium --type direct --fault sigkill --size-mb 8
```

Hard VM power-loss protocol: [`docs/testing/POWER_LOSS.md`](./docs/testing/POWER_LOSS.md).

---

## Docs Map

| Doc | Contents |
| :--- | :--- |
| [`docs/BASELINE.md`](./docs/BASELINE.md) | Real-world public stream &amp; site verification table |
| [`docs/store-build.md`](./docs/store-build.md) | Store build packaging &amp; permission justifications |
| [`docs/RELEASE_CHECKLIST.md`](./docs/RELEASE_CHECKLIST.md) | Store audit, listing copy, screenshots, and submission checklist |
| [`docs/BETA_TEST_GUIDE.md`](./docs/BETA_TEST_GUIDE.md) | 2-week / 10-person beta test plan and exit criteria |
| [`docs/architecture.md`](./docs/architecture.md) | Journal, write ordering, state machine, recovery pass |
| [`docs/browsers.md`](./docs/browsers.md) | Browser verification status and known gaps |
| [`docs/testing/POWER_LOSS.md`](./docs/testing/POWER_LOSS.md) | Manual VM power-cut test protocol |
| [`PRIVACY.md`](./PRIVACY.md) | Local-only data, rights notice, and permission disclosures |
| [`SECURITY.md`](./SECURITY.md) | Extension-only MV3 security model and vulnerability reporting |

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
