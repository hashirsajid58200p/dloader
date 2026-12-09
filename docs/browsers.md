# Cross-Browser Capability Notes

Version under test: **0.1.0**. Reliability path = pure browser engine (`companion_enabled` default **false**).

| Browser | Verified how | OPFS + SyncAccessHandle | Engine host | Downloads handoff | Notes |
| :--- | :--- | :---: | :--- | :--- | :--- |
| **Chromium (Playwright / Chrome for Testing 159)** | Chaos Phase 7 (matrix + randomized + 2 GiB) | Yes | Offscreen + worker | Yes | Primary automated Chromium target. Branded Chrome 137+ cannot load unpacked extensions via `--load-extension` in automation. |
| **Google Chrome (user install)** | Manual load of `dist/chrome/` | Yes (expected) | Offscreen + worker | Yes | Same MV3 path as Chromium; not re-run as full chaos on branded Chrome in CI. |
| **Brave / Edge** | Not separately automated | Yes (Chromium) | Offscreen + worker | Yes | Same Chromium extension APIs; treat as unverified siblings until spot-checked. |
| **Firefox 128+ (Playwright 159)** | Chaos Phase 7 | Yes | Manager tab + worker + Web Locks leader | Yes | Temporary add-on zip in automation; permanent install via signed/AMO later. |
| **Firefox Flatpak / Snap** | Not automated on this host | Expected, sandbox-sensitive | Manager tab | May need user download dir permissions | Companion was historically useful for Flatpak native writes; reliability promise does **not** require companion. Spot-check OPFS quota + Downloads before claiming Flatpak. |
| **Safari / iOS / Android** | Out of scope | — | — | — | Not targeted for this version. |

## What Phase 7 Proved (Automated)

- Chromium + Firefox: **528/528** chaos passes, **0** silent corruption (`bench/results/phase7-chaos.md`).  
- Faults include SIGKILL, close, offline, proxy cut, stall, throttle/503, expire, ETag change, quota, window-close, host-respawn, 2 GiB direct.  
- Types: direct, direct-large, HLS, HLS AES-128, DASH SegmentTemplate, split.

## What Was Not Proven Here

- Brave / Edge branded builds  
- Flatpak/Snap Firefox OPFS + Downloads UX  
- Real VM power-cut mid-`fsync` (see `docs/testing/POWER_LOSS.md`)  
- Store-signed / AMO distribution packages  

Update this table when a browser is manually or automatically verified.
