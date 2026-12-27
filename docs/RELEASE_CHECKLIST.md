# Release Checklist — Dloader: Video Downloader with Resume

**Date prepared:** December 27, 2026  
**Approved store title:** `Dloader: Video Downloader with Resume`  
**Current version:** `0.1.0` *(stay on `0.x` through the 2-week beta; only bump version when owner approves public store submission)*  
**Packages:**
- Chrome / Edge: `dist/store/dloader-0.1.0-chrome-store.zip`
- Firefox 128+: `dist/store/dloader-0.1.0-firefox-store.zip`

---

## 1. Name, Store, Trademark & Domain Audit (Checked 2026-12-27)

| Check | Result | Action / Notes |
| :--- | :--- | :--- |
| **Chrome Web Store** | Clear — no exact `"Dloader"` extension found | Ready for `Dloader: Video Downloader with Resume` |
| **Microsoft Edge Add-ons** | Clear — no exact `"Dloader"` extension found | Ready for `Dloader: Video Downloader with Resume` |
| **Firefox Add-ons (AMO)** | Clear — no exact `"Dloader"` extension found (only a user handle `DLoader`) | Update `FIREFOX_EXTENSION_ID` from `dloader@local.extension` to an owner-controlled domain ID (e.g. `dloader@getdloader.com`) before final AMO signing if desired |
| **Trademark search (USPTO / Justia web search)** | No registered `"Dloader"` trademark hit returned in search | Before commercial launch, perform a manual check on [tmsearch.uspto.gov](https://tmsearch.uspto.gov/) and [WIPO Global Brand Database](https://branddb.wipo.int/) |
| **Domains — taken (active DNS)** | `dloader.com`, `dloader.app`, `dloader.org`, `usedloader.com` | **Do not point canonical/privacy URLs at `dloader.app`** (removed from `website/` in Phase 6) |
| **Domains — no active DNS (verify at registrar)** | `getdloader.com`, `getdloader.app`, `dloader.dev`, `dloader.io`, `dloaderext.com` | Pick & register one if you want a custom marketing/privacy domain, or host the privacy policy on GitHub Pages / GitHub repo URL |

---

## 2. Pre-Submission Gate (Must Complete Before Public Submit)

- [ ] Complete **2-week beta with 10 testers** using [`docs/BETA_TEST_GUIDE.md`](./BETA_TEST_GUIDE.md)
- [ ] Triage and fix all beta-reported failures with reproduction tests
- [ ] Re-run `npm run ci && npm run build:store` and live Chrome + Firefox store-zip checks
- [ ] Confirm public privacy policy URL is live (either `https://github.com/hashirsajid58200p/dloader/blob/main/PRIVACY.md` or your registered domain `/privacy`)
- [ ] Owner explicitly approves final version (`0.1.0` or bumped `0.2.0` / `1.0.0`) and store submission

---

## 3. Store Listing Copy (Chrome Web Store, Edge Add-ons & Firefox AMO)

### Title
```text
Dloader: Video Downloader with Resume
```

### Short Summary (130 chars — within Chrome Web Store 132-char limit)
```text
Video downloader with durable resume for Chrome & Firefox. Save direct MP4/WebM, HLS, and DASH streams you have the right to save.
```

### Full Description
```text
Dloader is a self-contained, local-only video and audio downloader with durable chunked resume and post-assembly verification.

What it does:
• Resumes where it stopped: Saves every verified byte range or HLS/DASH segment to OPFS with a strict IndexedDB journal. If your connection drops, the service worker sleeps, or the browser closes, active downloads continue from the last durable chunk when you reopen the browser (downloads you paused stay paused).
• Verifies files before marking complete: Checks byte/segment counts, duration, audio/video track integrity, and container structure before handing the file to your browser's Downloads folder. Rejects HTML error pages, short responses, and mismatched Content-Range headers instead of saving broken files.
• Accurate qualities and honest audio: Lists only detected qualities with exact resolution, frame rate, codec, and estimated size. Offers original audio first and labels converted MP3 options clearly without upsampling above source quality.
• Full Download Manager: Queue priority, parallel download limit, global and per-job speed and connection limits, Pause All / Resume All, live speed graphs, thumbnails, rename before saving, Retry with preserved metadata, and Copy Error Details.
• 100% local privacy: Zero analytics, zero telemetry, zero accounts, and zero remote servers.

Honest limits & responsible use:
• Only download content that you own or have the right to save.
• Dloader does not bypass DRM (Widevine, PlayReady, FairPlay, SAMPLE-AES, and CENC streams are detected and refused).
• A browser extension cannot download while the browser is closed; partial progress stays on disk and resumes on reopen.
• Resume requires a server that supports byte ranges or segmented playlists. Signed links may expire and require reopening the video page to refresh.
• Removing the extension or clearing its site data deletes partial downloads.
```

---

## 4. Real Store Screenshots (`1280×800`, captured from `0.1.0` store build)

All four screenshots live in [`docs/screenshots/store/`](./screenshots/store/) and are real Chromium MV3 captures of `dist/store/chrome/`:

1. `docs/screenshots/store/01-manager-active.png` — Download Manager with live chunk map, live speed graph, Priority/Conn/Limit/Rename controls, and a completed verified MP4.
2. `docs/screenshots/store/02-popup-formats.png` — Toolbar popup detecting real video resolutions (`1080p`, `720p`, `480p`), codec/fps labels, Audio/Thumb tabs, and the visible rights notice.
3. `docs/screenshots/store/03-manager-recovery.png` — Durable recovery banner after closing and reopening the browser, resuming from the last verified chunk.
4. `docs/screenshots/store/04-popup-settings.png` — Settings panel (Pearl light theme) showing Auto-resume default ON, Inline video button default OFF, ad filter, thread/speed controls, and rights notice.

---

## 5. Store Review Justifications (Copy-Paste Ready)

### Single Purpose Statement (Chrome Web Store / Edge Add-ons)
> Download user-selected direct MP4/WebM, HLS, and DASH media streams from web pages the user visits, with durable local OPFS/IndexedDB pause/resume and post-assembly verification, strictly for content the user owns or has the right to save.

### Permission Justifications
- **`storage` & `unlimitedStorage`:** Persists user preferences, download queue records, IndexedDB crash journals, and multi-gigabyte OPFS temporary chunk staging files locally without hitting 5–10 MB storage caps.
- **`tabs`:** Reads the active tab's ID and URL when the user clicks the popup icon so detected formats for that tab are shown, and opens or focuses the extension's Download Manager tab.
- **`downloads`:** Hands verified, assembled files from OPFS into the browser's default Downloads folder via `chrome.downloads.download` and checks whether completed files still exist on disk.
- **`webRequest`** *(+ `webRequestBlocking` on Firefox)*: Observes HTTP/HTTPS media responses (`.mp4`, `.webm`, `.m3u8`, `.mpd`) to list available formats for the active tab, and on Firefox attaches session `Referer`/`Origin` headers to extension worker fetches toward media CDNs during active downloads.
- **`declarativeNetRequestWithHostAccess`** *(Chrome / Edge)*: Registers temporary session-only `Referer`/`Origin` header rules for media CDN hosts during active downloads and clears them immediately when downloads finish or cancel.
- **`offscreen`** *(Chrome / Edge)*: Hosts the dedicated OPFS + IndexedDB download engine worker required by Chromium MV3.
- **`notifications`:** Displays optional local desktop notifications when a download finishes or requires the user to refresh an expired media link.
- **`http://*/*` & `https://*/*` (Host Permissions):** Required so the user can detect and download direct/HLS/DASH media streams from any standard website and its associated media CDN domains. Does not access `file://` or browser-internal pages.
- **Remote Code:** **No.** All JavaScript, CSS, icons, and `mediabunny` / `@mediabunny/mp3-encoder` bundles are packaged locally inside the zip.
- **Data Collection:** **None.** Zero user data is collected, transmitted, or sold (`data_collection_permissions.required: ["none"]` in Firefox).

---

## 6. Submission Steps (Run Only After Beta + Owner Approval)

1. **Chrome Web Store** ([Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole)):
   - Upload `dist/store/dloader-<version>-chrome-store.zip`.
   - Paste title, summary, description, privacy policy URL, single purpose, and permission justifications above.
   - Upload the 4 `1280×800` screenshots from `docs/screenshots/store/` and the `128×128` store icon (`icons/icon128.png`).
   - Declare **Zero data collection** under Privacy Practices and **No remote code**.
   - *(Recommended for beta)* First publish to **Trusted Testers** (10 beta testers) for 2 weeks before changing visibility to Public.
2. **Microsoft Edge Add-ons** ([Partner Center](https://partner.microsoft.com/dashboard/microsoftedge)):
   - Upload the same `dist/store/dloader-<version>-chrome-store.zip` (identical Chromium MV3 package).
   - Paste the same metadata, screenshots, privacy policy URL, and reviewer notes.
3. **Firefox Add-ons (AMO)** ([Add-on Developer Hub](https://addons.mozilla.org/developers/)):
   - Upload `dist/store/dloader-<version>-firefox-store.zip` plus a source archive (`git archive --format=zip HEAD -o dloader-source.zip`) with build instructions (`Node.js 20+`, `npm ci && npm run build:store`) because the bundles are minified by `esbuild`.
   - *(Recommended for beta)* Submit as **Unlisted / Self-distributed** first to obtain a signed `.xpi` for Firefox beta testers, then submit as **Listed** after the 2-week beta passes.
