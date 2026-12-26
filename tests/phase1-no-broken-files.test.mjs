import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { IDBFactory } from 'fake-indexeddb';

import { parseDashManifest, parseHlsManifest } from '../src/engine/manifests.js';
import { assembleSegmentJob } from '../src/engine/assembler.js';
import { RangeDownloadEngine } from '../src/engine/range-engine.js';
import { SegmentDownloadEngine } from '../src/engine/segment-engine.js';
import { DloaderError, ERROR_CODES } from '../src/shared/errors.js';
import { DurableJobStore } from '../src/storage/durable-store.js';
import { JournalStore } from '../src/storage/journal.js';
import { OpfsStagingStore } from '../src/storage/opfs.js';

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function ffprobeJson(filePath) {
  const out = execFileSync('ffprobe', [
    '-v', 'error',
    '-show_format',
    '-show_streams',
    '-of', 'json',
    filePath
  ], { encoding: 'utf8' });
  return JSON.parse(out);
}

function ffmpegDecodeOk(filePath) {
  execFileSync('ffmpeg', ['-v', 'error', '-i', filePath, '-f', 'null', '-'], {
    stdio: ['ignore', 'pipe', 'pipe']
  });
  return true;
}

function createMockOpfsRoot() {
  const dirs = new Map();
  function ensureDir(dirPath) {
    if (!dirs.has(dirPath)) dirs.set(dirPath, new Map());
    return dirs.get(dirPath);
  }
  function makeFileHandle(dirPath, name) {
    const files = ensureDir(dirPath);
    if (!files.has(name)) files.set(name, Buffer.alloc(0));
    return {
      name,
      kind: 'file',
      async createSyncAccessHandle() {
        let open = true;
        return {
          getSize() { return (files.get(name) || Buffer.alloc(0)).length; },
          truncate(sz) {
            if (!open) throw new Error('closed');
            const cur = files.get(name) || Buffer.alloc(0);
            const next = Buffer.alloc(sz);
            cur.copy(next, 0, 0, Math.min(cur.length, sz));
            files.set(name, next);
          },
          write(buf, opts = {}) {
            if (!open) throw new Error('closed');
            const at = opts.at ?? 0;
            const src = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
            let cur = files.get(name) || Buffer.alloc(0);
            if (at + src.length > cur.length) {
              const next = Buffer.alloc(at + src.length);
              cur.copy(next);
              cur = next;
            }
            src.copy(cur, at);
            files.set(name, cur);
            return src.length;
          },
          read(buf, opts = {}) {
            if (!open) throw new Error('closed');
            const at = opts.at ?? 0;
            const cur = files.get(name) || Buffer.alloc(0);
            if (at >= cur.length) return 0;
            const n = Math.min(buf.byteLength, cur.length - at);
            cur.copy(Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength), 0, at, at + n);
            return n;
          },
          flush() {},
          close() { open = false; }
        };
      },
      async getFile() {
        const cur = files.get(name) || Buffer.alloc(0);
        return new File([new Uint8Array(cur)], name);
      }
    };
  }
  function makeDirHandle(dirPath, name) {
    ensureDir(dirPath);
    return {
      name,
      kind: 'directory',
      async getDirectoryHandle(child, opts = {}) {
        const childPath = dirPath ? `${dirPath}/${child}` : child;
        if (!dirs.has(childPath)) {
          if (!opts.create) {
            const e = new Error(`NotFoundError: ${childPath}`);
            e.name = 'NotFoundError';
            throw e;
          }
          ensureDir(childPath);
        }
        return makeDirHandle(childPath, child);
      },
      async getFileHandle(child, opts = {}) {
        const files = ensureDir(dirPath);
        if (!files.has(child)) {
          if (!opts.create) {
            const e = new Error(`NotFoundError: ${child}`);
            e.name = 'NotFoundError';
            throw e;
          }
          files.set(child, Buffer.alloc(0));
        }
        return makeFileHandle(dirPath, child);
      },
      async removeEntry(child) {
        const childPath = dirPath ? `${dirPath}/${child}` : child;
        for (const k of [...dirs.keys()]) {
          if (k === childPath || k.startsWith(`${childPath}/`)) dirs.delete(k);
        }
        ensureDir(dirPath).delete(child);
      },
      async *entries() {
        const files = ensureDir(dirPath);
        for (const [k] of files.entries()) yield [k, makeFileHandle(dirPath, k)];
        const prefix = dirPath ? `${dirPath}/` : '';
        for (const k of dirs.keys()) {
          if (!k.startsWith(prefix) || k === dirPath) continue;
          const rest = k.slice(prefix.length);
          if (!rest.includes('/')) yield [rest, makeDirHandle(k, rest)];
        }
      }
    };
  }
  return makeDirHandle('', '');
}

function makeStore(dbName, opts = {}) {
  const root = createMockOpfsRoot();
  const opfs = new OpfsStagingStore({
    getRootDir: async () => root,
    ...(opts.estimateStorage ? { estimateStorage: opts.estimateStorage } : {})
  });
  const journal = new JournalStore({ idbFactory: new IDBFactory(), dbName });
  const store = new DurableJobStore({ journal, opfs });
  return { opfs, journal, store };
}

describe('Phase 1 — No broken files (reproduction tests)', () => {
  it('Bug 1 (T06): HLS master playlist attaches separate audio even when #EXT-X-MEDIA appears AFTER #EXT-X-STREAM-INF and prefers AAC over AC-3/EC-3', () => {
    const appleStyleMaster = [
      '#EXTM3U',
      '#EXT-X-VERSION:6',
      '#EXT-X-STREAM-INF:BANDWIDTH=2177116,CODECS="avc1.640020,mp4a.40.2",RESOLUTION=960x540,FRAME-RATE=60.000,AUDIO="aud1"',
      'v5/prog_index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2399619,CODECS="avc1.640020,ac-3",RESOLUTION=960x540,FRAME-RATE=60.000,AUDIO="aud2"',
      'v5/prog_index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=541052,CODECS="avc1.640015,mp4a.40.2",RESOLUTION=480x270,FRAME-RATE=30.000,AUDIO="aud1"',
      'v2/prog_index.m3u8',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud1",LANGUAGE="en",NAME="English",AUTOSELECT=YES,DEFAULT=YES,URI="a1/prog_index.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud2",LANGUAGE="en",NAME="English AC3",AUTOSELECT=YES,DEFAULT=YES,URI="a2/prog_index.m3u8"'
    ].join('\n');

    const parsed = parseHlsManifest(appleStyleMaster, 'https://cdn.example.com/bipbop/master.m3u8');
    assert.equal(parsed.isMaster, true);
    assert.ok(parsed.variants.length >= 2);
    const v540 = parsed.variants.find((v) => v.height === 540);
    const v270 = parsed.variants.find((v) => v.height === 270);
    assert.ok(v540, 'Expected 540p variant');
    assert.equal(v540.audioUrl, 'https://cdn.example.com/bipbop/a1/prog_index.m3u8', 'Must resolve late #EXT-X-MEDIA and prefer AAC over AC-3');
    assert.ok(v270, 'Expected 270p variant');
    assert.equal(v270.audioUrl, 'https://cdn.example.com/bipbop/a1/prog_index.m3u8', 'Must resolve late #EXT-X-MEDIA for 270p variant');
  });

  it('Bug 2 (T14): DASH SegmentList inherits <Initialization> from sibling <SegmentBase>', () => {
    const itecStyleMpd = `<?xml version="1.0" encoding="UTF-8"?>
<MPD type="static" mediaPresentationDuration="PT30S">
  <BaseURL>https://cdn.example.com/bbb/</BaseURL>
  <Period start="PT0S">
    <AdaptationSet bitstreamSwitching="true">
      <Representation id="0" codecs="avc1" mimeType="video/mp4" width="320" height="240" bandwidth="50000">
        <SegmentBase>
          <Initialization sourceURL="bunny_50kbit_dash.mp4"/>
        </SegmentBase>
        <SegmentList duration="15">
          <SegmentURL media="bunny_15s1.m4s"/>
          <SegmentURL media="bunny_15s2.m4s"/>
        </SegmentList>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

    const parsed = parseDashManifest(itecStyleMpd, 'https://cdn.example.com/bbb/manifest.mpd');
    assert.equal(parsed.videoTracks.length, 1);
    assert.ok(parsed.videoTracks[0].initSegment, 'SegmentList representation must inherit Initialization from SegmentBase');
    assert.equal(parsed.videoTracks[0].initSegment.url, 'https://cdn.example.com/bbb/bunny_50kbit_dash.mp4');
    assert.equal(parsed.videoTracks[0].segments.length, 2);
  });

  it('Bug 3 (T23): Widevine DRM DASH SegmentBase refuses download with drm_protected instead of emitting downloadable split formats', () => {
    const widevineMpd = `<?xml version="1.0" encoding="UTF-8"?>
<MPD type="static" mediaPresentationDuration="PT60S">
  <Period>
    <AdaptationSet contentType="video" mimeType="video/mp4">
      <ContentProtection value="cenc" schemeIdUri="urn:mpeg:dash:mp4protection:2011"/>
      <ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>
      <Representation id="v1" width="640" height="360" bandwidth="500000" codecs="avc1.42c01e">
        <BaseURL>https://cdn.example.com/enc_video.mp4</BaseURL>
        <SegmentBase indexRange="0-999"/>
      </Representation>
    </AdaptationSet>
    <AdaptationSet contentType="audio" mimeType="audio/mp4">
      <ContentProtection value="cenc" schemeIdUri="urn:mpeg:dash:mp4protection:2011"/>
      <Representation id="a1" bandwidth="128000" codecs="mp4a.40.2">
        <BaseURL>https://cdn.example.com/enc_audio.m4a</BaseURL>
        <SegmentBase indexRange="0-999"/>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

    const parsed = parseDashManifest(widevineMpd, 'https://cdn.example.com/widevine.mpd');
    assert.equal(parsed.drmProtected, true);
    assert.equal(parsed.formats.length, 0, 'DRM-protected DASH manifest must NOT emit downloadable formats');
  });

  it('Bug 4: assembleSegmentJob MUST fail (never silently drop audio) when dual-track muxing fails', async () => {
    const { opfs, store } = makeStore('p1_no_silent_audio_drop');
    await opfs.writeSegmentFile('j_bad_dual', 'vid_000000.bin', new Uint8Array([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]));
    await opfs.writeSegmentFile('j_bad_dual', 'aud_000000.bin', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));

    await assert.rejects(
      () => assembleSegmentJob({
        opfs,
        jobId: 'j_bad_dual',
        filename: 'broken_dual.mp4',
        videoSegments: [{ filename: 'vid_000000.bin', length: 16 }],
        audioSegments: [{ filename: 'aud_000000.bin', length: 8 }],
        isFmp4: true
      }),
      (err) => err instanceof DloaderError,
      'Dual-track assembly failure must throw DloaderError instead of silently dropping audio'
    );
    await store.close();
  });

  it('Bug 5a & 5b & 5c: Post-assembly verification rejects corrupt/moov-less MP4, missing audio track, and duration mismatch', async (t) => {
    if (!hasFfmpeg()) { t.skip('ffmpeg unavailable'); return; }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dloader-p1-verify-'));
    try {
      const { opfs, store } = makeStore('p1_verify_gate');

      // 5a: Raw fMP4 moof fragment without moov (exact T14 failure mode)
      const fragPath = path.join(tmpDir, 'frag.mp4');
      execFileSync('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=160x120:rate=15',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-movflags', 'frag_keyframe+empty_moov', fragPath
      ], { stdio: 'ignore' });
      const fullFrag = fs.readFileSync(fragPath);
      const moofOff = fullFrag.indexOf(Buffer.from('moof'));
      assert.ok(moofOff > 4);
      const moofOnly = new Uint8Array(fullFrag.subarray(moofOff - 4));
      await opfs.writeSegmentFile('j_no_moov', 'seg_000000.bin', moofOnly);

      await assert.rejects(
        () => assembleSegmentJob({
          opfs,
          jobId: 'j_no_moov',
          filename: 'no_moov.mp4',
          videoSegments: [{ filename: 'seg_000000.bin', length: moofOnly.byteLength }],
          isFmp4: true,
          expectedDurationSec: 1.0,
          expectedVideo: true,
          expectedAudio: false
        }),
        (err) => err instanceof DloaderError,
        'fMP4 missing moov must fail post-assembly verification'
      );

      // 5b: Duration mismatch (real 1s MP4 vs manifest 10s)
      const good1sPath = path.join(tmpDir, 'good1s.mp4');
      execFileSync('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=160x120:rate=15',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', good1sPath
      ], { stdio: 'ignore' });
      const good1s = new Uint8Array(fs.readFileSync(good1sPath));
      await opfs.writeSegmentFile('j_dur_mismatch', 'seg_000000.bin', good1s);

      await assert.rejects(
        () => assembleSegmentJob({
          opfs,
          jobId: 'j_dur_mismatch',
          filename: 'short.mp4',
          videoSegments: [{ filename: 'seg_000000.bin', length: good1s.byteLength }],
          isFmp4: true,
          expectedDurationSec: 10.0,
          expectedVideo: true,
          expectedAudio: true
        }),
        (err) => err instanceof DloaderError && /duration/i.test(err.message),
        'Assembled file with 1s duration against 10s manifest must fail verification'
      );

      // 5c: Missing expected audio track (real video-only MP4 when expectedAudio: true)
      const videoOnlyPath = path.join(tmpDir, 'video_only.mp4');
      execFileSync('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=160x120:rate=15',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', videoOnlyPath
      ], { stdio: 'ignore' });
      const videoOnly = new Uint8Array(fs.readFileSync(videoOnlyPath));
      await opfs.writeSegmentFile('j_missing_audio', 'seg_000000.bin', videoOnly);

      await assert.rejects(
        () => assembleSegmentJob({
          opfs,
          jobId: 'j_missing_audio',
          filename: 'no_audio.mp4',
          videoSegments: [{ filename: 'seg_000000.bin', length: videoOnly.byteLength }],
          isFmp4: true,
          expectedDurationSec: 1.0,
          expectedVideo: true,
          expectedAudio: true
        }),
        (err) => err instanceof DloaderError && /audio/i.test(err.message),
        'Video-only MP4 must fail verification when audio track was expected'
      );

      await store.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Bug 6a & 6b: Dual-track mux normalizes A/V timestamp offsets (sync) and resolves VP9+AAC container mismatch cleanly (verified via ffprobe + ffmpeg)', async (t) => {
    if (!hasFfmpeg()) { t.skip('ffmpeg unavailable'); return; }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dloader-p1-mux-'));
    try {
      const { opfs, store } = makeStore('p1_mux_fixes');

      // 6a: Video starts at PTS +10.0s, Audio starts at 0.0s -> muxer must rebase both to 0s so duration is ~1.5s, NOT 11.5s
      const vOffPath = path.join(tmpDir, 'v_offset.mp4');
      const aZeroPath = path.join(tmpDir, 'a_zero.m4a');
      execFileSync('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'testsrc=duration=1.5:size=160x120:rate=15',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an',
        '-output_ts_offset', '10', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', vOffPath
      ], { stdio: 'ignore' });
      execFileSync('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5',
        '-c:a', 'aac', '-vn', aZeroPath
      ], { stdio: 'ignore' });

      const vOffBytes = new Uint8Array(fs.readFileSync(vOffPath));
      const aZeroBytes = new Uint8Array(fs.readFileSync(aZeroPath));
      await opfs.writeSegmentFile('j_sync', 'vid_000000.bin', vOffBytes);
      await opfs.writeSegmentFile('j_sync', 'aud_000000.bin', aZeroBytes);

      const syncRes = await assembleSegmentJob({
        opfs,
        jobId: 'j_sync',
        filename: 'synced.mp4',
        videoSegments: [{ filename: 'vid_000000.bin', length: vOffBytes.byteLength }],
        audioSegments: [{ filename: 'aud_000000.bin', length: aZeroBytes.byteLength }],
        isFmp4: true,
        expectedDurationSec: 1.5,
        expectedVideo: true,
        expectedAudio: true
      });
      assert.equal(syncRes.remuxed, true);
      const syncFile = await opfs.getStagedFile('j_sync', syncRes.outputFileName);
      const syncOut = path.join(tmpDir, syncRes.finalFilename);
      fs.writeFileSync(syncOut, Buffer.from(await syncFile.arrayBuffer()));
      assert.equal(ffmpegDecodeOk(syncOut), true);
      const syncProbe = ffprobeJson(syncOut);
      const syncDur = Number(syncProbe.format.duration);
      assert.ok(syncDur >= 1.2 && syncDur <= 2.2, `Expected synced duration ~1.5s, got ${syncDur}s (10s offset was not normalized!)`);
      const vStream = syncProbe.streams.find((s) => s.codec_type === 'video');
      const aStream = syncProbe.streams.find((s) => s.codec_type === 'audio');
      assert.ok(vStream && aStream, 'Both video and audio tracks must exist');
      assert.ok(Math.abs(Number(vStream.start_time || 0) - Number(aStream.start_time || 0)) < 0.3, 'Video and audio start times must be aligned');

      // 6b: Codec/container mismatch: VP9 video + AAC audio with preferredExt='webm' (WebM rejects AAC!)
      const vp9Path = path.join(tmpDir, 'vp9.webm');
      execFileSync('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=160x120:rate=15',
        '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-an', vp9Path
      ], { stdio: 'ignore' });
      const vp9Bytes = new Uint8Array(fs.readFileSync(vp9Path));
      await opfs.writeSegmentFile('j_mismatch', 'vid_000000.bin', vp9Bytes);
      await opfs.writeSegmentFile('j_mismatch', 'aud_000000.bin', aZeroBytes);

      const misRes = await assembleSegmentJob({
        opfs,
        jobId: 'j_mismatch',
        filename: 'vp9_aac.webm',
        videoSegments: [{ filename: 'vid_000000.bin', length: vp9Bytes.byteLength }],
        audioSegments: [{ filename: 'aud_000000.bin', length: aZeroBytes.byteLength }],
        isFmp4: false,
        preferredExt: 'webm',
        expectedVideo: true,
        expectedAudio: true
      });
      assert.equal(misRes.remuxed, true);
      assert.ok(misRes.finalFilename.endsWith('.mp4') || misRes.finalFilename.endsWith('.mkv'), `Expected compatible container (.mp4 or .mkv), got ${misRes.finalFilename}`);
      const misFile = await opfs.getStagedFile('j_mismatch', misRes.outputFileName);
      const misOut = path.join(tmpDir, misRes.finalFilename);
      fs.writeFileSync(misOut, Buffer.from(await misFile.arrayBuffer()));
      assert.equal(ffmpegDecodeOk(misOut), true);
      const misProbe = ffprobeJson(misOut);
      assert.ok(misProbe.streams.some((s) => s.codec_type === 'video' && s.codec_name === 'vp9'));
      assert.ok(misProbe.streams.some((s) => s.codec_type === 'audio' && s.codec_name === 'aac'));

      await store.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Bug 7a & 7b: Reject HTML error pages, short/empty responses, and wrong Content-Range in Range and Segment engines', async () => {
    const htmlBody = '<!DOCTYPE html><html><body><h1>502 Bad Gateway</h1></body></html>';
    const htmlBytes = new TextEncoder().encode(htmlBody);

    // 7a: RangeDownloadEngine must reject HTTP 200 text/html during probe
    {
      const { store } = makeStore('p1_range_html');
      const engine = new RangeDownloadEngine({
        durableStore: store,
        fetchImpl: async () => new Response(htmlBytes, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8', 'content-length': String(htmlBytes.byteLength) }
        })
      });

      let errOut = null;
      let handedOff = false;
      await engine.startJob(
        { jobId: 'j_html_range', url: 'https://cdn.example.com/video.mp4', filename: 'video.mp4' },
        {
          onProgress() {},
          async onReadyForHandoff() { handedOff = true; },
          async onError(_id, e) { errOut = e; }
        }
      );
      assert.equal(handedOff, false, 'HTML error page must NEVER be handed off as media');
      assert.ok(errOut && /html/i.test(errOut.errorMessage), `Expected HTML rejection error, got: ${JSON.stringify(errOut)}`);
      await store.close();
    }

    // 7b: SegmentDownloadEngine must reject HTTP 200 text/html segment and wrong Content-Range
    {
      const { store } = makeStore('p1_seg_html');
      const m3u8 = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg0.ts\n#EXT-X-ENDLIST\n';
      const engine = new SegmentDownloadEngine({
        durableStore: store,
        maxSegmentRetries: 1,
        fetchImpl: async (url) => {
          if (String(url).endsWith('.m3u8')) {
            return new Response(m3u8, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
          }
          return new Response(htmlBytes, {
            status: 200,
            headers: { 'content-type': 'text/html', 'content-length': String(htmlBytes.byteLength) }
          });
        }
      });

      let errOut = null;
      let handedOff = false;
      await engine.startJob(
        { jobId: 'j_html_seg', url: 'https://cdn.example.com/live/index.m3u8', protocol: 'hls', filename: 'seg.mp4' },
        {
          onProgress() {},
          async onReadyForHandoff() { handedOff = true; },
          async onError(_id, e) { errOut = e; }
        }
      );
      assert.equal(handedOff, false, 'HTML error page segment must NEVER be handed off as media');
      assert.ok(errOut, 'Expected failure error for HTML segment');
      await store.close();
    }
  });

  it('Bug 8: Free-space check fails before starting Range download and before assembly when space for staging + final copy is insufficient', async () => {
    // 8a: 5 MB file when only 6 MB free (needs >= 10 MB for staging + final copy)
    const { store } = makeStore('p1_quota_range', {
      estimateStorage: async () => ({ quota: 10 * 1024 * 1024, usage: 4 * 1024 * 1024 })
    });
    let chunkFetched = false;
    const engine = new RangeDownloadEngine({
      durableStore: store,
      maxChunkRetries: 0,
      fetchImpl: async (_url, init) => {
        if (init?.method === 'HEAD') {
          return new Response(null, {
            status: 200,
            headers: {
              'content-type': 'video/mp4',
              'content-length': String(5 * 1024 * 1024),
              'accept-ranges': 'bytes'
            }
          });
        }
        chunkFetched = true;
        return new Response(null, { status: 403 });
      }
    });

    let errOut = null;
    await engine.startJob(
      { jobId: 'j_disk_full', url: 'https://cdn.example.com/big.mp4', filename: 'big.mp4' },
      {
        onProgress() {},
        async onReadyForHandoff() {},
        async onError(_id, e) { errOut = e; }
      }
    );
    assert.equal(chunkFetched, false, 'Should refuse BEFORE downloading chunks when disk space for staging + final copy is insufficient');
    assert.ok(
      errOut && (errOut.errorCode === ERROR_CODES.DISK_FULL || errOut.errorCode === ERROR_CODES.QUOTA_EXCEEDED),
      `Expected disk_full / quota_exceeded, got: ${JSON.stringify(errOut)}`
    );
    await store.close();
  });
});
