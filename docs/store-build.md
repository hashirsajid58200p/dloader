# `STORE_BUILD` Sketch (Not Enabled)

`STORE_BUILD` is a compile-time flag in `scripts/build.mjs`:

```bash
STORE_BUILD=1 npm run build:js   # defines __STORE_BUILD__ === true
npm run build                    # default: __STORE_BUILD__ === false
```

**Do not enable it for normal development or the reliability proof.** The flag exists so a future store listing can compile out policy-sensitive code without maintaining a fork.

---

## What Would Be Compiled Out (Sketch)

When `__STORE_BUILD__` is true, the intended future gates are:

| Area | Why stores care | Suggested treatment |
| :--- | :--- | :--- |
| YouTube / site-specific extractors that look like “download as video” helpers beyond generic link capture | Store policies on downloading third-party streaming media | Stub extractors; keep generic sniff of direct `.mp4` / `.m3u8` / `.mpd` the user already opened if policy allows |
| Companion daemon / Native Messaging paths | Remote code / native host installs | Already behind `companion_enabled` (default off); store build would strip UI + IPC entirely |
| Wide host permissions / `<all_urls>` content scripts | Permission prompts | Narrow matches; optional optional_permissions |
| Any remaining DRM circumvention adjacent code | Hard ban | Already refuse Widevine / PlayReady / FairPlay / SAMPLE-AES / CENC — keep refusal, remove unused parsers if any |
| Remote component fetch for yt-dlp EJS | Network + supply chain | N/A if companion is stripped |

What **stays** in a store build:

- Crash-only OPFS + journal Range/Segment engines  
- Manager / popup IDM UI  
- Chaos-proven resume / typed errors  
- DRM detection that **refuses** protected streams  

---

## Current Status

- Flag is wired into esbuild `define` and declared in `src/types/chrome-env.d.ts`.  
- No production feature branches on `__STORE_BUILD__` yet (Phase 1 placeholder).  
- Enabling the flag today does **not** remove companion or extractors — that work is explicitly deferred.  

When store packaging is scheduled, implement the table above behind `if (__STORE_BUILD__)` / dead-code elimination and add a CI job that builds both variants.
