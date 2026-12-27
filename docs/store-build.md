# Store Build (`npm run build:store`)

Dloader ships a dedicated store build pipeline (`STORE_BUILD=true`) that compiles store-compliant packages for Chrome/Edge Web Store and Firefox Add-ons (AMO) without maintaining a separate fork.

```bash
npm run build:store
```

Outputs:
- `dist/store/chrome/` and `dist/store/dloader-<version>-chrome-store.zip`
- `dist/store/firefox/` and `dist/store/dloader-<version>-firefox-store.zip`

---

## What the Store Build Removes (Compile-Time Stripped)

The store build does **not** hide restricted code behind a runtime flag. When `STORE_BUILD=true`:

1. **Zero YouTube code, hosts, or wording:**
   - `esbuild` replaces `src/background/youtube.js` with `scripts/store-stubs/youtube-stub.js` (empty no-ops).
   - `src/content/page-hook.js` is replaced with `src/content/page-hook-store.js` (generic SPA route hook + Instagram/Facebook JSON media detector only).
   - `__STORE_BUILD__` is defined as compile-time `true`, allowing esbuild dead-code elimination to strip all remaining YouTube branches, strings, thumbnail helpers, and message handlers from every bundle.
   - `*://*.youtube.com/*` is removed from `content_scripts`.
2. **No companion daemon or native messaging:**
   - The `companion/` directory and `nativeMessaging` permission have been removed completely from the repository and all builds.
3. **Unused permissions stripped:**
   - `scripting` is removed from store manifests (it was only used by non-store page extraction).
   - Duplicate `declarativeNetRequest` is removed in favor of `declarativeNetRequestWithHostAccess` on Chrome.
   - `<all_urls>` is narrowed to `http://*/*` and `https://*/*`.

---

## Remaining Store Permissions & Justifications

Every remaining permission in the store manifests has a direct, user-visible justification:

| Permission | Browsers | Justification |
| :--- | :--- | :--- |
| `storage` | Chrome, Firefox | Persists user settings (parallel limit, speed limit, auto-resume) and download queue metadata locally. |
| `unlimitedStorage` | Chrome, Firefox | Allows multi-gigabyte OPFS temporary chunk staging and IndexedDB crash journals without hitting default 5–10 MB quotas. |
| `tabs` | Chrome, Firefox | Reads the active tab ID/URL when opening the popup to show detected media for that tab, and opens/focuses the Manager tab. |
| `downloads` | Chrome, Firefox | Hands verified, assembled files from OPFS into the browser's native Downloads folder and verifies completed files on disk. |
| `webRequest` | Chrome, Firefox | Observes HTTP/HTTPS media responses (MP4, WebM, HLS `.m3u8`, DASH `.mpd`) to detect playable formats and qualities. |
| `webRequestBlocking` | Firefox only | Attaches temporary session `Referer`/`Origin` headers to Firefox worker fetches toward media CDNs during active downloads. |
| `declarativeNetRequestWithHostAccess` | Chrome only | Registers temporary session-only `Referer`/`Origin` header rules on media CDN hosts during active downloads. |
| `offscreen` | Chrome only | Hosts the dedicated OPFS + IndexedDB download engine worker in Chromium Manifest V3. |
| `notifications` | Chrome, Firefox | Displays optional local notifications when a download completes or requires link refresh. |
| `http://*/*`, `https://*/*` | Chrome, Firefox | Required to detect media streams and fetch byte ranges/segments on standard websites and media CDNs the user visits. |

---

## Verification

`tests/phase5-store-build.test.mjs` runs `npm run build:store` and scans both the unpacked directories (`dist/store/chrome`, `dist/store/firefox`) and every file inside both packaged `.zip` archives to guarantee zero YouTube, companion, or `nativeMessaging` references survive.
