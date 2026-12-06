# Security Policy

## Local-First & Zero-Telemetry Architecture

Dloader runs **100% locally** on your machine with zero external backend servers, zero analytics, and zero data collection (`data_collection_permissions.required: ['none']` in Firefox builds):

- **Loopback-Only Companion Daemon (`companion/dloader_daemon.py`):** Binds strictly to `127.0.0.1:47921` (never exposed to LAN or external interfaces). Every HTTP request enforces an explicit `Origin` allowlist (`moz-extension://`, `chrome-extension://`, `extension://`, `safari-web-extension://`) — requests from any website origin receive `403 Forbidden`.
- **Safe Subprocess Execution (`companion/dloader_host.py`):** Invokes local `yt-dlp` and `ffmpeg` via argument arrays (`subprocess.run` / `subprocess.Popen` without `shell=True`), preventing command injection from untrusted video titles or URLs.
- **No Remote Code Execution in Extension Pages:** Enforces Manifest V3 CSP (`script-src 'self' 'wasm-unsafe-eval'; object-src 'self';`), bundles all UI icons and fonts locally with zero third-party CDNs, and performs all browser-mode TS→MP4 remuxing and MP3 encoding locally via `mediabunny` + `@mediabunny/mp3-encoder`.
- **No DRM Circumvention:** Dloader is designed for standard web media, HLS/DASH streams, and platforms supported by `yt-dlp`, and intentionally excludes DRM-protected OTT services.

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `3.3.x` | Yes |
| `< 3.3` | No |

## Reporting a Vulnerability

If you discover a security or privacy issue (for example, a localhost origin-check bypass, command injection in the companion host, or CSP/XSS issue in extension pages):

1. Please **do not** open a public issue with exploit details.
2. Report privately via GitHub Security Advisories on [`hashirsajid58200p/dloader`](https://github.com/hashirsajid58200p/dloader/security/advisories) or contact the maintainer directly.
3. Include reproduction steps, browser/OS version, and impact so a fix can be verified and released promptly.
