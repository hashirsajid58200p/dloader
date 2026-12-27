# Security Policy

## Local-First & Zero-Telemetry Architecture

Dloader runs **100% locally** inside your browser with zero external backend servers, zero companion binaries, zero analytics, and zero data collection (`data_collection_permissions.required: ['none']` in Firefox builds):

- **Strict Message Origin & Action Validation:** Every `chrome.runtime.onMessage` handler enforces sender authentication (`src/shared/message-guard.js`). Content scripts and web pages cannot invoke privileged download control actions (`START_DOWNLOAD`, `CANCEL_JOB`, `UPDATE_SETTINGS`, etc.) or spoof another tab's media list.
- **Closed Shadow DOM & Trusted Input:** When the optional inline download button is enabled, it mounts inside a closed Shadow DOM and requires `event.isTrusted === true` on user interactions so untrusted page scripts cannot trigger actions programmatically.
- **No Remote Code Execution in Extension Pages:** Enforces Manifest V3 CSP (`script-src 'self' 'wasm-unsafe-eval'; object-src 'self';`), bundles all UI icons and fonts locally with zero third-party CDNs, and performs all TS/fMP4 remuxing and MP3 conversion locally via `mediabunny` + `@mediabunny/mp3-encoder`.
- **Cookie-Free Source Descriptors:** Saved URL-refresh metadata strips `Cookie` and `Authorization` headers before persistence.
- **No DRM Circumvention:** Dloader is designed for standard web media and adaptive HLS/DASH streams that the user has the right to save, and explicitly detects and refuses DRM-protected streams (Widevine, PlayReady, FairPlay, `SAMPLE-AES`, `CENC`).

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `0.1.x` | Yes |
| `< 0.1` | No |

## Reporting a Vulnerability

If you discover a security or privacy issue (for example, a message-origin bypass, XSS/CSP issue in extension pages, or unintended header leakage):

1. Please **do not** open a public issue with exploit details.
2. Report privately via GitHub Security Advisories on [`hashirsajid58200p/dloader`](https://github.com/hashirsajid58200p/dloader/security/advisories) or contact the maintainer directly.
3. Include reproduction steps, browser/OS version, and impact so a fix can be verified and released promptly.
