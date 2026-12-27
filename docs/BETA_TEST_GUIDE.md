# Beta Test Guide (2 Weeks · 10 Testers)

**Build under test:** `Dloader: Video Downloader with Resume` v`0.1.0` (store build)  
**Goal:** Run a real-world **two-week beta with 10 people** across Chrome, Edge, and Firefox before public store submission, fix every failure found, and confirm zero silent corruption.

---

## 1. Tester Roster & Coverage Target (10 People)

Aim for 10 testers covering all target browsers and OSes:

| Slot | Browser | OS | Focus Scenarios |
| :--- | :--- | :--- | :--- |
| 1–4 | Google Chrome (stable) | Windows 11 / macOS / Linux | Daily MP4/HLS/DASH downloads, browser restart auto-resume |
| 5–6 | Microsoft Edge (stable) | Windows 11 / macOS | Store zip compatibility, queue priority, speed limits |
| 7–9 | Firefox 128+ (stable) | Windows 11 / macOS / Linux | Signed beta `.xpi` / temp load, Manager tab recovery, HLS/DASH |
| 10 | Chrome or Firefox on slow/flaky Wi-Fi or hotspot | Any | Mid-download Wi-Fi drop, sleep/wake, expired signed URL refresh |

---

## 2. How Beta Testers Install the `0.1.0` Store Build

1. **Chrome / Edge:**
   - Recommended: Install via Chrome Web Store **Trusted Testers** private link (using `dist/store/dloader-0.1.0-chrome-store.zip`), **or** unzip `dist/store/dloader-0.1.0-chrome-store.zip` and load via `chrome://extensions` → **Developer mode** → **Load unpacked**.
2. **Firefox 128+:**
   - Recommended: Install the AMO **Unlisted** signed `.xpi` built from `dist/store/dloader-0.1.0-firefox-store.zip`, **or** load `dist/store/dloader-0.1.0-firefox-store.zip` temporarily at `about:debugging#/runtime/this-firefox`.

**Responsible Use Reminder for Testers:** Test only with your own videos, public test streams (for example Blender Open Movies, HLS.js demo streams, DASH-IF public test vectors), or content you have the right to save.

---

## 3. Two-Week Test Checklist (Ask Every Tester to Run)

### Week 1 — Core Reliability & Playback
- [ ] Download a direct MP4/WebM (> 20 MB) and play it from start to end — verify A/V sync and no freeze/truncation.
- [ ] Download a multi-bitrate HLS stream (`.m3u8`) and an audio-only option (check that original audio appears first and MP3 is labeled as converted).
- [ ] Close the entire browser at ~40% progress, reopen it, and confirm active downloads auto-resume while any download you manually paused stays paused.
- [ ] Toggle Wi-Fi off for 30 seconds mid-download, reconnect, and verify it resumes without restarting from 0%.
- [ ] Put the laptop to sleep mid-download, wake it up, and verify completion.

### Week 2 — Manager Controls & Edge Cases
- [ ] Queue 3 downloads with `Max parallel = 1`, change one job's Priority to **High**, and confirm ordering.
- [ ] Set a per-job speed limit and connection limit, use **Rename** before saving, and test **Pause all** / **Resume all**.
- [ ] Trigger a failed or expired download and click **Copy error** — verify the copied error details clearly explain why it failed.
- [ ] Confirm DRM-protected streams are cleanly refused with a clear message (never silently corrupt).

---

## 4. Reporting Bugs & Exit Criteria

When reporting any issue, testers paste the output of **Copy error** plus:
1. Browser name + version and OS.
2. Page URL (public test stream or description of media type: direct / HLS / DASH).
3. What happened vs. what was expected.

**Beta Exit Criteria (required before public store submission):**
- All 10 testers complete the 2-week window.
- **Zero silent corruptions** (no file marked Completed that fails to play cleanly).
- Every reproducible failure is fixed with a regression test and verified in real Chrome and Firefox.
- Owner approves final release version and public submission to Chrome Web Store, Microsoft Edge Add-ons, and Firefox AMO.
