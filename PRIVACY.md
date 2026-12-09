# Privacy Policy — Dloader

**Effective Date:** December 9, 2026  
**Extension:** Dloader — Video Downloader  
**Developer:** Hashir Sajid  
**Source Code:** https://github.com/hashirsajid58200p/dloader

---

## Summary

**Dloader collects zero user data.** Everything runs locally inside your browser. There are no analytics, no telemetry, no user accounts, and no external Dloader servers (`data_collection_permissions.required: ["none"]` in Firefox builds).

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
- **Origin Private File System (OPFS):** Stages downloaded byte ranges and HLS/DASH/split media segments locally until assembly and handoff to your browser's Downloads folder.
- **IndexedDB:** Stores the crash-recovery journal (chunk completion status, CRC32 digests, server `ETag` / `Last-Modified` validators, and rolling backup records).

You can delete individual jobs or clear completed history directly from the Dloader Manager, and uninstalling the extension removes its local extension storage and OPFS data automatically.

---

## 3. Private / Incognito Browsing

If you allow Dloader to run in Private / Incognito windows:

- Storage in Incognito/Private contexts is ephemeral and cleared by the browser when the private session closes.
- Dloader displays a warning in the UI so you know Private-window downloads do not persist across full window close.

---

## 4. Permissions Explained

Dloader requests only the browser permissions required to detect media streams, fetch ranges/segments reliably, and hand completed files to your Downloads folder:

| Permission | Purpose |
| :--- | :--- |
| `storage` &amp; `unlimitedStorage` | Saves settings, job records, IndexedDB crash journals, and multi-gigabyte OPFS temporary staging files locally without arbitrary 5 MB/10 MB caps. |
| `tabs` &amp; `scripting` | Identifies the active tab when you open the popup, injects the media-detection bridge on pages you visit, and opens or focuses the Dloader Manager tab. |
| `downloads` | Hands assembled files from OPFS to your browser's native Downloads manager and checks whether completed files still exist on disk. |
| `webRequest` (+ `webRequestBlocking` on Firefox) | Observes media requests (MP4, HLS `.m3u8`, DASH `.mpd`) to list downloadable qualities and injects required `Referer`/`Origin` headers on Firefox extension worker requests to media CDNs. |
| `declarativeNetRequest` &amp; `declarativeNetRequestWithHostAccess` | Registers temporary session-only header rules (`Referer`/`Origin`) on media CDN requests during active downloads so CDNs authorize the transfer. |
| `offscreen` (Chrome / Chromium) | Runs the background OPFS/IndexedDB download worker reliably inside a Chromium offscreen document. |
| `notifications` | Shows optional local notifications when downloads finish or require URL refresh. |
| `nativeMessaging` | Used **only** if you explicitly enable the optional local companion daemon (`companion_enabled`, default `false`). Communicates strictly over native messaging or loopback `127.0.0.1:47921`. |
| `<all_urls>` (`http://*/*` &amp; `https://*/*` on Firefox) | Allows media detection and direct range/segment downloads across any standard website or CDN you visit. |

---

## 5. Third-Party Services, DRM &amp; Remote Code

- **Zero remote code:** Dloader contains zero third-party SDKs, ad networks, or remote scripts. All UI assets, icons, and `mediabunny` / `@mediabunny/mp3-encoder` muxing bundles ship inside the extension package.
- **No DRM circumvention:** Streams encrypted with Widevine, PlayReady, FairPlay, `SAMPLE-AES`, or `CENC` are detected and refused.
- **External support links:** Clicking optional links to Patreon, X, Discord, or GitHub simply opens those websites in a new browser tab and transmits no extension data.

---

## 6. Contact

If you have questions about privacy or security, open an issue at:  
https://github.com/hashirsajid58200p/dloader/issues

For security vulnerabilities, follow the private reporting steps in [SECURITY.md](./SECURITY.md).
