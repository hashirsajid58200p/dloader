<p align="center">
  <img src="./images/logo.png" width="84" height="84" alt="Dloader mascot logo" />
</p>

<h1 align="center">Dloader — Universal Video &amp; Audio Downloader</h1>

<p align="center">
  Manifest V3 browser extension (Chrome &amp; Firefox) with an optional local <strong>yt-dlp + FFmpeg</strong> companion daemon for full-speed <strong>SD to 4K/8K UHD</strong>, <strong>HLS/DASH remuxing</strong>, and <strong>MP3 audio</strong> downloads across YouTube, social platforms, and streaming sites — 100% local with zero telemetry.
</p>

<p align="center">
  <a href="https://github.com/hashirsajid58200p/dloader/releases"><img src="https://img.shields.io/badge/version-0.1.0-F05818?style=flat-square" alt="Version 0.1.0" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-10B981?style=flat-square" alt="License MIT" /></a>
  <img src="https://img.shields.io/badge/Manifest-V3%20(Chrome%20%26%20Firefox)-2563EB?style=flat-square" alt="Manifest V3" />
  <img src="https://img.shields.io/badge/Telemetry-Zero%20(100%25%20Local)-111112?style=flat-square" alt="Zero Telemetry" />
  <img src="https://img.shields.io/badge/Engine-yt--dlp%20%2B%20FFmpeg%20%2B%20MediaBunny-F2B830?style=flat-square&logoColor=111112" alt="Hybrid Engine" />
  <img src="https://img.shields.io/badge/Flatpak-Firefox%20Ready-38BDF8?style=flat-square" alt="Flatpak Firefox Ready" />
</p>

---

## Screenshots

| Detected Formats (SD → 4K UHD &amp; MP3) | Active Download Queue |
| :---: | :---: |
| <img src="./docs/screenshots/popup-videos-dark.png" width="320" alt="Dloader popup showing 4K UHD, 1440p, 1080p, 720p, and 360p download options" /> | <img src="./docs/screenshots/popup-queue-dark.png" width="320" alt="Dloader active queue showing live progress bar, download speed, ETA, and completed MP3" /> |
| *Tabbed Video / Audio / Subtitles picker with one-click Best Quality button.* | *Live multi-fragment progress, speed, ETA, and toolbar `%` badge sync.* |

| Light Mode &amp; Engine Settings | Persistent Full-Tab Download Manager |
| :---: | :---: |
| <img src="./docs/screenshots/popup-settings-light.png" width="320" alt="Dloader light mode settings showing Native yt-dlp engine status and parallel threads" /> | <img src="./docs/screenshots/download-manager.png" alt="Dloader full-tab Download Manager showing active queue and saved download history" /> |
| *Switch themes, toggle floating video mascot, set threads (`4–16`), and verify Native Engine.* | *Dedicated full-tab queue and history manager with instant file &amp; folder reveal.* |

---

## Key Capabilities

| Capability | How Dloader Handles It |
| :--- | :--- |
| **YouTube &amp; Social Media** | Extracts full adaptive streams (`144p` → `1080p` → `1440p` → `2160p 4K` / `4320p 8K`) with automatic `ffmpeg` video+audio merge via local `yt-dlp` (`--js-runtimes node --remote-components ejs:github`), eliminating `360p` caps and `403 SERVER_FORBIDDEN` errors. |
| **Universal HLS &amp; Streaming Sniffer** | Intercepts `.m3u8`, `.mpd`, `.mp4`, `.webm`, and subtitle tracks across streaming sites, automatically grouping multi-CDN master &amp; child playlists into **one clean Video Card** per video. |
| **Real MP3 &amp; Audio Extraction** | Exports `320k / 192k / 128k MP3` (with embedded artwork &amp; metadata in Native Mode, or client-side via `@mediabunny/mp3-encoder` in Browser Mode) plus original `M4A` audio and `.vtt` subtitles. |
| **Floating Video Mascot Picker** | Injects a non-intrusive Shadow-DOM Dloader mascot directly over open videos (hidden on YouTube home feeds, hover previews, and ads) with a one-click Video / Audio / Subs format popover. |
| **Flatpak-Safe Companion Daemon** | Runs a lightweight `127.0.0.1:47921` localhost companion (`systemd --user` service) so sandboxed **Flatpak Firefox**, Snap Firefox, Chrome, Brave, and Edge all get full-speed native disk writes without Native Messaging sandbox blocks. |
| **IDM-Grade Pause, Resume &amp; Auto-Recovery** | True Pause &amp; Resume anytime (persisted in `~/.cache/dloader/state.json`, surviving browser/PC restarts), automatic `Waiting for internet…` recovery on Wi-Fi drops, isolated staging (zero `.part` clutter in `~/Downloads`), and `ffprobe` + `-movflags +faststart` zero-corruption verification. |

---

## Architecture

```mermaid
flowchart LR
  A["Active Tab\n(page-hook.js + content.js)"] -->|"Shadow DOM Mascot\n&amp; DOM Video Hooks"| B["background.js\nSniffer, Grouping &amp; Queue"]
  C["webRequest Network Sniffer\n(.m3u8 / .mpd / .mp4 / .vtt)"] -->|"Headers + Root-Domain Dedup"| B
  B -->|"Primary: HTTP 127.0.0.1:47921\n(Flatpak-Safe Origin Lock)"| D["companion/dloader_daemon.py\nyt-dlp + Node EJS + FFmpeg"]
  B -->|"Fallback 1: Native Messaging"| E["companion/dloader_host.py\nStdio Host"]
  B -->|"Fallback 2: Browser Engine"| F["offscreen.html / manager.html\nMediaBunny TS→MP4 &amp; MP3"]
  D -->|"Direct Disk Write"| G["~/Downloads"]
  B <-->|"Reactive chrome.storage"| H["Popup UI &amp; Full-Tab\nDownload Manager"]
```

---

## Security &amp; Privacy

- **Zero Telemetry &amp; 100% Local Processing:** No analytics, no external APIs, and no third-party font/icon CDNs. Firefox builds declare `data_collection_permissions.required: ['none']`.
- **Extension-Only Localhost Guard:** `companion/dloader_daemon.py` binds exclusively to `127.0.0.1:47921` and rejects any non-extension `Origin` header with `403 Forbidden`.
- **Safe Argument Execution:** All `yt-dlp` and `ffmpeg` invocations use direct argument arrays (`shell=False`) — untrusted titles or URLs are never interpolated into a shell.

See [SECURITY.md](./SECURITY.md) for full details and responsible disclosure instructions.

---

## Tech Stack

- **Extension Core:** Manifest V3 (Chrome, Brave, Edge, Firefox `128+`) bundled via `esbuild`
- **UI &amp; Styling:** Tailwind CSS `3.4`, offline `@iconify/tailwind` + `@iconify-json/lucide`, Matte Graphite &amp; Light theme tokens
- **Native Companion Engine:** Zero-dependency Python 3 (`ThreadingHTTPServer` + `systemd --user`), `yt-dlp`, `ffmpeg`, Node.js EJS runtime, optional `aria2c`
- **Browser Fallback Engine:** `mediabunny` (in-browser TS→MP4 &amp; split Video+Audio muxing) + `@mediabunny/mp3-encoder`

---

## Quick Start

### 1. Build the Extension

```bash
# Install dependencies
npm install

# Build Chrome MV3 root bundle + auto-export Firefox MV3 zip
npm run build
```

- **Chrome / Brave / Edge:** Open `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select `dist/chrome/`.
- **Firefox / Flatpak Firefox:** Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → select the generated `dist/dloader-0.1.0-firefox.zip` (override output path via `DLOADER_FIREFOX_OUT=/path/to/out.zip`).

### 2. Install the Native Companion (Recommended for YouTube 4K &amp; Full Speed)

Requires `python3`, `yt-dlp`, `ffmpeg`, and `node` (optional: `aria2c` for 16-connection acceleration).

**Linux (Standard &amp; Flatpak Firefox / Chrome):**
```bash
chmod +x companion/install.sh
./companion/install.sh
```
This installs and starts `~/.config/systemd/user/dloader-companion.service` on `127.0.0.1:47921` and registers the Native Messaging manifest. Open **Dloader → Settings** and verify **Engine** shows `Native · yt-dlp`.

**Windows:**
```bat
companion\install.bat
```

---

## Chaos Benchmarks (Reliability Proof)

Reproduce the Phase 7 reliability numbers locally (requires Playwright Chromium/Chrome for Testing + Firefox):

```bash
npm run build
# Playwright Chromium must support --load-extension (branded Chrome 137+ does not).
npx playwright install chromium firefox

# Full sparse matrix (direct, large direct, HLS, AES, DASH, split × Chromium/Firefox)
npm run chaos -- --matrix phase7 --browser all --size-mb 3 --large-size-mb 48 \
  --out bench/results/phase7-matrix

# ≥100 seeded randomized runs per major fault class (crash / network / server / constraint)
npm run chaos -- --matrix randomized --browser all --runs-per-class 100 --seed 20261209 \
  --size-mb 3 --large-size-mb 32 --out bench/results/phase7-random

# Single large direct file (2 GiB+)
npm run chaos -- --browser all --type direct-large --fault none,sigkill,drop \
  --large-size-mb 2048 --out bench/results/phase7-large
```

Reports are written as JSON + Markdown under `bench/results/`. Compare against the Phase 0 baseline (`bench/results/baseline.json`). Manual hard power-loss steps live in [`docs/testing/POWER_LOSS.md`](./docs/testing/POWER_LOSS.md).

**Honest limits:** no downloading while the browser is closed; servers without `Range` are non-resumable (reported honestly); live HLS is best-effort; incognito storage is ephemeral.

---

## Project Structure

```text
├── companion/
│   ├── dloader_daemon.py           # Flatpak-safe localhost companion (127.0.0.1:47921)
│   ├── dloader_host.py             # Native Messaging stdio host &amp; shared yt-dlp/ffmpeg engine
│   ├── install.sh                  # Linux systemd --user &amp; native host installer
│   └── install.bat                 # Windows native host installer
├── docs/screenshots/               # Live UI screenshots (Videos, Queue, Settings, Manager)
├── icons/                          # 16, 48, 128px extension icons
├── images/                         # Dloader mascot illustrations &amp; logo assets
├── scripts/
│   └── build.mjs                   # esbuild bundler &amp; Firefox MV3 zip packager
├── src/
│   ├── background/                 # Service worker, sniffer/grouping, YouTube parser, queue, native bridge
│   ├── content/                    # Floating Shadow-DOM mascot, format popover, MAIN-world page hook
│   ├── engine/                     # Browser-mode HLS/MP4 fetcher, MediaBunny muxer, MP3 encoder
│   ├── manager/                    # Persistent full-tab Download Manager controller
│   ├── offscreen/                  # Chrome MV3 offscreen media worker
│   ├── popup/                      # Popup UI controller (Videos, Queue, History, Settings)
│   └── shared/                     # Data schemas, formatters, and settings defaults
├── LICENSE                         # MIT License
└── SECURITY.md                     # Local-first privacy &amp; security policy
```

---

## License

Released under the [MIT License](./LICENSE) — Copyright (c) 2026 Hashir Sajid.
