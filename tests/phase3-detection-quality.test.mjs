// Phase 3 reproduction tests — Detection, Quality, Audio honesty, Ads/SPA, and Page-Message Security
// Written BEFORE fixes per Rule 2; every test here must fail before Phase 3 changes and pass after.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as schema from '../src/shared/schema.js';
import { parseDashManifest, parseHlsManifest } from '../src/engine/manifests.js';
import { buildYoutubeMediaFromResponses } from '../src/background/youtube.js';
import { mergeMediaList } from '../src/background/sniffer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('Phase 3 — Detection, Quality, Audio Honesty & Page-Message Security', async (t) => {
  await t.test('Bug 1a: resolutionToLabel preserves exact real heights (432p != 360p, no duplicate 360p)', () => {
    assert.equal(schema.resolutionToLabel(432, 768), '432p');
    assert.equal(schema.resolutionToLabel(360, 640), '360p');
    assert.equal(schema.resolutionToLabel(540, 960), '540p');
    assert.equal(schema.resolutionToLabel(2160, 3840), '2160p 4K');
    assert.equal(schema.resolutionToLabel(180, 320), '180p');
  });

  await t.test('Bug 1b: DASH manifest extracts fps, clean codec, exact height labels, and estimatedBytes', () => {
    const mpd = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT10M0S">
  <Period id="p0">
    <AdaptationSet contentType="video" mimeType="video/mp4" frameRate="30000/1001">
      <SegmentTemplate timescale="1000" duration="4000" initialization="init-$RepresentationID$.m4s" media="seg-$RepresentationID$-$Number$.m4s" startNumber="1" />
      <Representation id="v432" width="768" height="432" bandwidth="1200000" codecs="avc1.64001f" />
      <Representation id="v360" width="640" height="360" bandwidth="800000" codecs="avc1.4d401e" />
      <Representation id="v1080_60" width="1920" height="1080" frameRate="60" bandwidth="5000000" codecs="avc1.64002a" />
    </AdaptationSet>
    <AdaptationSet contentType="audio" mimeType="audio/mp4">
      <SegmentTemplate timescale="1000" duration="4000" initialization="init-a.m4s" media="seg-a-$Number$.m4s" startNumber="1" />
      <Representation id="a1" bandwidth="128000" codecs="mp4a.40.2" />
    </AdaptationSet>
  </Period>
</MPD>`;
    const parsed = parseDashManifest(mpd, 'https://cdn.example.com/stream/manifest.mpd');
    const videos = parsed.formats.filter((f) => f.hasVideo);
    const labels = videos.map((f) => f.label);

    assert.deepEqual(labels, ['1080p', '432p', '360p'], 'Distinct heights must not collapse into duplicate 360p labels');
    assert.equal(videos[0].fps, 60, '1080p representation frameRate=60 must be extracted');
    assert.ok(Math.abs((videos[1].fps || 0) - 29.97) < 0.1, `Expected ~29.97fps from AdaptationSet, got ${videos[1].fps}`);
    assert.equal(videos[0].codec, 'H.264', 'Clean codec label must be populated');
    assert.ok((videos[0].estimatedBytes || 0) > 300_000_000, 'Estimated size should be computed from duration & bitrate');

    const audio = parsed.formats.find((f) => !f.hasVideo);
    assert.ok(audio, 'Original audio track must be present');
    assert.equal(audio.isOriginal, true, 'Original audio track must be flagged isOriginal: true');
    assert.equal(audio.codec, 'AAC', 'Original audio codec must be AAC');
  });

  await t.test('Bug 1c: HLS master routes audio-only STREAM-INF to audioTracks (never fake Auto video) and populates codec/fps', () => {
    // Mirrors T16b Unified Streaming scte35.isml/.m3u8 structure
    const m3u8 = `#EXTM3U
#EXT-X-VERSION:4
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio-aacl-128",LANGUAGE="en",NAME="English",DEFAULT=YES
#EXT-X-STREAM-INF:BANDWIDTH=1316000,CODECS="mp4a.40.2,avc1.42C01F",RESOLUTION=1280x720,FRAME-RATE=25,AUDIO="audio-aacl-128"
video-720.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=150000,CODECS="mp4a.40.2",AUDIO="audio-aacl-128"
audio-128.m3u8
`;
    const parsed = parseHlsManifest(m3u8, 'https://demo.example.com/live/.m3u8');
    assert.equal(parsed.variants.length, 1, 'Audio-only STREAM-INF must not be emitted as a fake Auto video variant');
    assert.equal(parsed.variants[0].label, '720p');
    assert.equal(parsed.variants[0].fps, 25);
    assert.equal(parsed.variants[0].codec, 'H.264');
    assert.equal(parsed.audioTracks.length, 1, 'Audio-only STREAM-INF must be routed into audioTracks');
    assert.equal(parsed.audioTracks[0].isOriginal, true);
    assert.equal(parsed.audioTracks[0].bandwidth, 150000);
    assert.equal(parsed.audioTracks[0].codec, 'AAC');
  });

  await t.test('Bug 2a: YouTube offers Original audio FIRST, labels MP3 as Converted, and never exceeds source bitrate', async () => {
    const ytResp = {
      videoDetails: {
        videoId: 'jNQXAC9IVRw',
        title: 'Me at the zoo',
        lengthSeconds: '19'
      },
      streamingData: {
        formats: [],
        adaptiveFormats: [
          {
            itag: 133,
            url: 'https://rr1.googlevideo.com/videoplayback?itag=133',
            mimeType: 'video/mp4; codecs="avc1.4d4015"',
            width: 320,
            height: 240,
            fps: 15,
            bitrate: 242000,
            contentLength: '570000'
          },
          {
            itag: 140,
            url: 'https://rr1.googlevideo.com/videoplayback?itag=140',
            mimeType: 'audio/mp4; codecs="mp4a.40.2"',
            bitrate: 129792,
            contentLength: '309288'
          }
        ]
      }
    };
    const media = await buildYoutubeMediaFromResponses('jNQXAC9IVRw', [ytResp]);
    assert.ok(media, 'Expected built YouTube media');
    const audioFormats = media.formats.filter((f) => f.hasVideo === false);
    assert.ok(audioFormats.length >= 2, 'Expected original audio + at least one converted MP3');

    // Original audio MUST come first
    assert.equal(audioFormats[0].protocol, 'direct', 'Original audio must be listed first before converted MP3');
    assert.equal(audioFormats[0].isConverted, false);
    assert.match(audioFormats[0].label, /original/i);

    // MP3 must be labeled Converted and NEVER exceed 128k for a 129.8 kbps AAC source
    const mp3Formats = audioFormats.filter((f) => f.protocol === 'mp3');
    assert.ok(mp3Formats.length >= 1, 'Expected converted MP3 option');
    for (const mp3 of mp3Formats) {
      assert.equal(mp3.isConverted, true, 'MP3 must be flagged isConverted: true');
      assert.match(mp3.label, /converted/i, `MP3 label "${mp3.label}" must clearly state Converted`);
      assert.ok(
        (mp3.mp3Bitrate || mp3.bandwidth) <= 128000,
        `MP3 bitrate ${mp3.mp3Bitrate || mp3.bandwidth} must NOT exceed 128k source quality`
      );
    }
  });

  await t.test('Bug 2b: mergeMediaList keeps Original audio ahead of Converted MP3 and groups duplicates cleanly', () => {
    const incoming = {
      id: 'm1',
      dedupKey: 'hls_https://cdn.example.com/master.m3u8',
      sourceUrl: 'https://cdn.example.com/master.m3u8',
      host: 'cdn.example.com',
      title: 'Sample Stream',
      protocol: 'hls',
      isDrm: false,
      formats: [
        {
          id: 'f_mp3',
          url: 'https://cdn.example.com/audio.m3u8',
          height: 0,
          bandwidth: 192000,
          mp3Bitrate: 192000,
          codec: 'MP3',
          label: 'MP3 · 192k (Converted)',
          ext: 'mp3',
          protocol: 'mp3',
          isConverted: true,
          hasVideo: false,
          hasAudio: true
        },
        {
          id: 'f_orig',
          url: 'https://cdn.example.com/audio.m3u8',
          height: 0,
          bandwidth: 128000,
          codec: 'AAC',
          label: 'Original Audio (English)',
          ext: 'm4a',
          protocol: 'hls',
          isOriginal: true,
          isConverted: false,
          hasVideo: false,
          hasAudio: true
        },
        {
          id: 'f_720_a',
          url: 'https://cdn.example.com/720.m3u8?token=1',
          height: 720,
          fps: 30,
          bandwidth: 2000000,
          codec: 'H.264',
          label: '720p',
          ext: 'mp4',
          protocol: 'hls',
          hasVideo: true,
          hasAudio: true
        },
        {
          id: 'f_720_b',
          url: 'https://cdn.example.com/720.m3u8?token=2',
          height: 720,
          fps: 30,
          bandwidth: 2000000,
          codec: 'H.264',
          label: '720p',
          ext: 'mp4',
          protocol: 'hls',
          hasVideo: true,
          hasAudio: true
        }
      ]
    };

    const merged = mergeMediaList([], incoming);
    assert.equal(merged.length, 1);
    const videos = merged[0].formats.filter((f) => f.hasVideo !== false);
    const audios = merged[0].formats.filter((f) => f.hasVideo === false);
    assert.equal(videos.length, 1, 'Duplicate 720p video formats should be grouped into one entry');
    assert.equal(audios[0].id, 'f_orig', 'Original 128k audio MUST sort strictly ahead of converted 192k MP3');

    // Segmented DASH formats share the same MPD URL with different heights/representationIds — must NOT collapse!
    const dashIncoming = {
      id: 'm_dash',
      dedupKey: 'dash_https://cdn.example.com/bbb.mpd',
      sourceUrl: 'https://cdn.example.com/bbb.mpd',
      host: 'cdn.example.com',
      title: 'BBB DASH',
      protocol: 'dash',
      isDrm: false,
      formats: [
        { id: 'd1', url: 'https://cdn.example.com/bbb.mpd', representationId: 'v1080', height: 1080, fps: 30, codec: 'H.264', label: '1080p', ext: 'mp4', protocol: 'dash', hasVideo: true, hasAudio: true },
        { id: 'd2', url: 'https://cdn.example.com/bbb.mpd', representationId: 'v432', height: 432, fps: 30, codec: 'H.264', label: '432p', ext: 'mp4', protocol: 'dash', hasVideo: true, hasAudio: true },
        { id: 'd3', url: 'https://cdn.example.com/bbb.mpd', representationId: 'v360', height: 360, fps: 30, codec: 'H.264', label: '360p', ext: 'mp4', protocol: 'dash', hasVideo: true, hasAudio: true }
      ]
    };
    const mergedDash = mergeMediaList([], dashIncoming);
    assert.deepEqual(
      mergedDash[0].formats.map((f) => f.label),
      ['1080p', '432p', '360p'],
      'DASH formats sharing the same MPD URL must preserve all distinct heights'
    );
  });

  await t.test('Bug 3: Ad/bumper URL filtering catches ad networks & ad query params without blocking real media', () => {
    assert.equal(schema.isIgnoredMediaUrl('https://ads.pubmatic.com/video/promo.mp4', true), true);
    assert.equal(schema.isIgnoredMediaUrl('https://cdn.fwmrm.net/ad/spot.mp4', true), true);
    assert.equal(schema.isIgnoredMediaUrl('https://rr1.googlevideo.com/videoplayback?oad=1&mime=video/mp4', true), true);
    assert.equal(schema.isIgnoredMediaUrl('https://cdn.example.com/assets/blank.mp4', true), true);
    assert.equal(schema.isIgnoredMediaUrl('https://media.w3.org/2010/05/sintel/trailer.mp4', true), false);
  });

  await t.test('Bug 4: SPA navigation helper detects route changes cleanly and page-hook hooks history.pushState globally', async () => {
    const guard = await import('../src/shared/message-guard.js');
    assert.equal(
      guard.shouldClearOnRouteChange('https://example.com/watch?v=aaa', 'https://example.com/watch?v=bbb'),
      true,
      'Query change on SPA route must clear stale media'
    );
    assert.equal(
      guard.shouldClearOnRouteChange('https://example.com/videos/1', 'https://example.com/videos/2'),
      true,
      'Path change on SPA route must clear stale media'
    );
    assert.equal(
      guard.shouldClearOnRouteChange('https://example.com/videos/1', 'https://example.com/videos/1#comments'),
      false,
      'Plain anchor hash change must NOT wipe detected video'
    );
    assert.equal(
      guard.shouldClearOnRouteChange('https://example.com/#/video/1', 'https://example.com/#/video/2'),
      true,
      'Hash-router SPA navigation (#/...) must clear stale media'
    );

    const pageHookSrc = fs.readFileSync(path.join(ROOT, 'src/content/page-hook.js'), 'utf8');
    assert.match(pageHookSrc, /history\.pushState/, 'page-hook.js must hook history.pushState for SPA navigation');
  });

  await t.test('Bug 5a: validatePageWindowMessage blocks web-page download commands, cross-origin, and malicious URLs/protocols', async () => {
    const guard = await import('../src/shared/message-guard.js');

    // Web page tries to start or pause a download via postMessage
    assert.equal(
      guard.validatePageWindowMessage(
        { type: 'START_DOWNLOAD', action: 'START_DOWNLOAD', payload: { url: 'https://evil.example/a.mp4' } },
        'https://example.com',
        'https://example.com/watch'
      ).ok,
      false,
      'Web page must never be able to trigger START_DOWNLOAD via postMessage'
    );

    // Cross-origin spoofing
    assert.equal(
      guard.validatePageWindowMessage(
        { type: 'DLOADER_ROUTE_CHANGE', payload: { url: 'https://example.com/other' } },
        'https://evil.example',
        'https://example.com/watch'
      ).ok,
      false,
      'Cross-origin window message must be rejected'
    );

    // Malicious platform media payload: file:// URL, native protocol, forged cookies
    const badMedia = guard.validatePageWindowMessage(
      {
        type: 'DLOADER_PLATFORM_MEDIA',
        payload: {
          title: 'Spoofed',
          protocol: 'native',
          headers: { cookie: 'stolen=1', authorization: 'Bearer x' },
          formats: [
            { url: 'file:///etc/passwd', protocol: 'native', ext: 'mp4', hasVideo: true },
            { url: 'javascript:alert(1)', protocol: 'direct', ext: 'mp4', hasVideo: true }
          ]
        }
      },
      'https://example.com',
      'https://example.com/page'
    );
    assert.equal(badMedia.ok, false, 'Media with only non-http URLs / native protocol must be rejected');

    // Valid platform media gets stripped of page-supplied headers & forbidden protocols
    const mixedMedia = guard.validatePageWindowMessage(
      {
        type: 'DLOADER_PLATFORM_MEDIA',
        payload: {
          title: 'Legit Video',
          protocol: 'direct',
          headers: { cookie: 'forged=1' },
          formats: [
            { url: 'https://cdn.example.com/v.mp4', protocol: 'direct', ext: 'mp4', height: 720, hasVideo: true },
            { url: 'https://cdn.example.com/bad.mp4', protocol: 'native', ext: 'mp4', height: 1080, hasVideo: true }
          ]
        }
      },
      'https://example.com',
      'https://example.com/page'
    );
    assert.equal(mixedMedia.ok, true);
    assert.equal(mixedMedia.media.formats.length, 1, 'Native-protocol format must be dropped');
    assert.equal(mixedMedia.media.headers?.cookie, undefined, 'Page-supplied headers must be stripped');
  });

  await t.test('Bug 5b: authorizeRuntimeMessage blocks web-tab content scripts from mutating or starting arbitrary downloads', async () => {
    const guard = await import('../src/shared/message-guard.js');
    const extId = 'abcdef123456';
    const extOrigin = `chrome-extension://${extId}/`;

    const webSender = { id: extId, tab: { id: 42, url: 'https://evil.example/page' }, url: 'https://evil.example/page' };
    const popupSender = { id: extId, url: `${extOrigin}popup.html` };
    const managerTabSender = { id: extId, tab: { id: 99, url: `${extOrigin}manager.html` }, url: `${extOrigin}manager.html` };
    const foreignSender = { id: 'other-extension', url: 'chrome-extension://other-extension/bg.js' };

    // Foreign extension blocked
    assert.equal(guard.authorizeRuntimeMessage({ action: 'PAUSE_JOB', jobId: 'j1' }, foreignSender, { extId, extOrigin }).allowed, false);

    // Web content script CANNOT pause, resume, cancel, change speed, save settings, or spoof offscreen events
    for (const action of [
      'PAUSE_JOB',
      'RESUME_JOB',
      'CANCEL_JOB',
      'RETRY_JOB',
      'SET_SPEED_LIMIT',
      'SET_JOB_CONNECTIONS',
      'SAVE_SETTINGS',
      'CLEAR_HISTORY',
      'OPEN_DOWNLOAD',
      'OFFSCREEN_READY_FOR_SAVE',
      'OFFSCREEN_PROGRESS',
      'QUICK_DOWNLOAD_BEST'
    ]) {
      assert.equal(
        guard.authorizeRuntimeMessage({ action, jobId: 'j1' }, webSender, { extId, extOrigin }).allowed,
        false,
        `Web content script must NOT be allowed to invoke ${action}`
      );
    }

    // Web content script CANNOT start download when inlineButton is disabled (default)
    assert.equal(
      guard.authorizeRuntimeMessage({ action: 'START_DOWNLOAD' }, webSender, { extId, extOrigin, inlineButtonEnabled: false }).allowed,
      false,
      'Web content script must NOT start downloads when inlineButton is disabled'
    );

    // Extension popup AND manager-in-tab ARE allowed privileged actions
    assert.equal(guard.authorizeRuntimeMessage({ action: 'PAUSE_JOB', jobId: 'j1' }, popupSender, { extId, extOrigin }).allowed, true);
    assert.equal(guard.authorizeRuntimeMessage({ action: 'START_DOWNLOAD' }, managerTabSender, { extId, extOrigin }).allowed, true);

    // Shadow DOM in content/index.js must be closed so page JS cannot click download buttons
    const contentSrc = fs.readFileSync(path.join(ROOT, 'src/content/index.js'), 'utf8');
    assert.match(contentSrc, /attachShadow\(\{\s*mode:\s*['"]closed['"]\s*\}\)/, 'Floating widget must use closed Shadow DOM');
  });
});
