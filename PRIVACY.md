# Privacy Policy — Dloader

**Effective Date:** December 27, 2026  
**Extension:** Dloader: Video Downloader with Resume  
**Developer:** Hashir Sajid  
**Source Code:** https://github.com/hashirsajid58200p/dloader

---

## Summary

**Dloader collects zero user data.** Everything runs locally inside your browser. There are no analytics, no telemetry, no user accounts, no external companion apps, and no remote Dloader servers (`data_collection_permissions.required: ["none"]` in Firefox builds).

**Responsible Use:** You must only download content that you own or have the legal right to save. Dloader does not bypass DRM or access controls.

---

## 1. Data We Do Not Collect

Dloader does **not** collect, transmit, store remotely, sell, or share any of the following:

- Browsing history or visited page URLs
- Downloaded filenames, video titles, or media URLs
- Personal information, IP addresses, or device identifiers
- Usage analytics, crash reports, or telemetry events
- Cookies, authentication tokens, or form inputs

Persisted URL-refresh source descriptors stored for resuming expired media links omit cookies and authentication headers.

---

## 2. Local Storage Only

Dloader stores your preferences, download queue records, and in-progress file data strictly on your own device:

- **`chrome.storage.local` / `chrome.storage.session`:** Stores user settings (thread limits, speed limits, auto-resume preference), job index metadata, completed history entries, and session-scoped `declarativeNetRequest` rule mappings.
- **Origin Private File System (OPFS):** Stages downloaded byte ranges and HLS/DASH/split media segments locally until post-assembly verification and handoff to your browser's Downloads folder.
- **IndexedDB:** Stores the crash-recovery journal (chunk completion status, CRC32 digests, server `ETag` / `Last-Modified` validators, and rolling backup records).

You can delete individual jobs or clear completed history directly from the Dloader Manager. Uninstalling the extension or clearing its site data removes its local storage and partial downloads automatically.

---

## 3. Private / Incognito Browsing

If you allow Dloader to run in Private / Incognito windows:

- Storage in Incognito/Private contexts is ephemeral and cleared by the browser when the private session closes.
- Dloader displays a warning in the UI so you know Private-window downloads do not persist across full window close.

---

## 4. Permissions Explained

Dloader is a self-contained Manifest V3 browser extension and requests only the permissions required to detect media on standard web pages, download ranges/segments reliably, and hand verified files to your Downloads folder:

| Permission | Purpose |
| :--- | :--- |
| `storage` &amp; `unlimitedStorage` | Saves local settings, IndexedDB crash journals, and multi-gigabyte OPFS temporary staging files without arbitrary 5 MB/10 MB storage caps. |
| `tabs` | Reads the active tab's ID and URL when you open the popup so Dloader shows media detected for that tab, and opens or focuses the Dloader Manager tab. |
| `downloads` | Hands verified, assembled files from OPFS to your browser's native Downloads manager and checks whether completed files still exist on disk. |
| `webRequest` (+ `webRequestBlocking` on Firefox) | Observes media requests (direct MP4/WebM, HLS `.m3u8`, DASH `.mpd`) to list available qualities and attaches required `Referer`/`Origin` headers on Firefox worker requests to media CDNs. |
| `declarativeNetRequestWithHostAccess` (Chrome / Chromium) | Registers temporary session-only header rules (`Referer`/`Origin`) on media CDN requests during active downloads so CDNs authorize the transfer. |
| `offscreen` (Chrome / Chromium) | Runs the background OPFS/IndexedDB download worker inside a Chromium MV3 offscreen document. |
| `notifications` | Shows optional local desktop notifications when downloads finish or require a page refresh. |
| `http://*/*` &amp; `https://*/*` (host permissions) | Allows media detection and direct range/segment downloads on standard HTTP/HTTPS pages and media CDNs you visit. Does not grant access to `file://`, `chrome://`, or browser-internal pages. |

---

## 5. Third-Party Services, DRM &amp; Remote Code

- **Zero remote code:** Dloader contains zero third-party SDKs, ad networks, or remote scripts. All UI assets, icons, and `mediabunny` / `@mediabunny/mp3-encoder` muxing bundles ship inside the extension package.
- **No DRM circumvention:** Streams encrypted with Widevine, PlayReady, FairPlay, `SAMPLE-AES`, or `CENC` are detected and refused.
- **Content rights:** Users are responsible for complying with applicable copyright law and website terms of service, and must only download content they have the right to save.
- **External support links:** Clicking optional links to Patreon, X, Discord, or GitHub simply opens those websites in a new browser tab and transmits no extension data.

---

## 6. Contact

If you have questions about privacy or security, open an issue at:  
https://github.com/hashirsajid58200p/dloader/issues

For security vulnerabilities, follow the private reporting steps in [SECURITY.md](./SECURITY.md).
