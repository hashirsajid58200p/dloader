import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { after, before, describe, it } from 'node:test';
import { IDBFactory } from 'fake-indexeddb';

import {
  assertNotDrm,
  expandDashTemplate,
  parseDashManifest,
  parseHlsManifest
} from '../src/engine/manifests.js';
import { assembleSegmentJob } from '../src/engine/assembler.js';
import { SegmentDownloadEngine } from '../src/engine/segment-engine.js';
import { JOB_STATES } from '../src/engine/state-machine.js';
import { DloaderError, ERROR_CODES } from '../src/shared/errors.js';
import { DurableJobStore } from '../src/storage/durable-store.js';
import { JournalStore } from '../src/storage/journal.js';
import { OpfsStagingStore } from '../src/storage/opfs.js';
import { createTestServer } from '../tools/testserver/index.mjs';

const FIXTURES_DIR = path.resolve(new URL('./fixtures/manifests/', import.meta.url).pathname);

/**
 * In-memory OPFS mock implementing SyncAccessHandle + File for deterministic Node tests.
 */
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
          getSize() {
            return (files.get(name) || Buffer.alloc(0)).length;
          },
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
        for (const fname of files.keys()) yield [fname, makeFileHandle(dirPath, fname)];
        const prefix = dirPath ? `${dirPath}/` : '';
        for (const k of dirs.keys()) {
          if (k !== dirPath && k.startsWith(prefix)) {
            const rest = k.slice(prefix.length);
            if (!rest.includes('/')) yield [rest, makeDirHandle(k, rest)];
          }
        }
      }
    };
  }
  return makeDirHandle('', 'root');
}

function makeEngine(dbName, opts = {}) {
  const rootDir = createMockOpfsRoot();
  const opfs = new OpfsStagingStore({ getRootDir: async () => rootDir });
  const journal = new JournalStore({ idbFactory: new IDBFactory(), dbName });
  const store = new DurableJobStore({
    opfs,
    journal,
    storageMgr: {
      persist: async () => true,
      persisted: async () => true,
      estimate: async () => ({ quota: 20 * 1024 * 1024 * 1024, usage: 0 })
    }
  });
  const engine = new SegmentDownloadEngine({
    durableStore: store,
    stallTimeoutMs: opts.stallTimeoutMs || 900,
    networkPollMs: opts.networkPollMs || 150,
    verifyMedia: opts.verifyMedia ?? false,
    fetchFn: opts.fetchFn
  });
  return { store, engine, opfs };
}

describe('Phase 4 manifest parsers (HLS & DASH fixtures + DRM detection)', () => {
  it('parses HLS master playlist with variants, audio groups, and subtitles', () => {
    const text = fs.readFileSync(path.join(FIXTURES_DIR, 'hls-master-vod.m3u8'), 'utf8');
    const parsed = parseHlsManifest(text, 'https://cdn.example.invalid/live/master.m3u8');

    assert.equal(parsed.isMaster, true);
    assert.equal(parsed.drmProtected, false);
    assert.equal(parsed.variants.length, 3);
    assert.equal(parsed.variants[0].height, 1080);
    assert.equal(parsed.variants[0].url, 'https://cdn.example.invalid/live/video/1080p/prog_index.m3u8');
    assert.equal(parsed.variants[0].audioUrl, 'https://cdn.example.invalid/live/audio/en/prog_index.m3u8');
    assert.equal(parsed.audioTracks.length, 2);
    assert.equal(parsed.subtitles.length, 1);
  });

  it('parses HLS media playlist with AES-128 key rotation, EXT-X-MAP, BYTERANGE continuations, and DISCONTINUITY', () => {
    const text = fs.readFileSync(
      path.join(FIXTURES_DIR, 'hls-aes128-rotation-byterange-discontinuity.m3u8'),
      'utf8'
    );
    const parsed = parseHlsManifest(text, 'https://cdn.example.invalid/vod/media.m3u8');

    assert.equal(parsed.isMaster, false);
    assert.equal(parsed.isLive, false);
    assert.equal(parsed.drmProtected, false);
    assert.equal(parsed.segments.length, 4);

    // Segment 0: explicit byterange + init_a + key k1 with explicit IV
    assert.deepEqual(parsed.segments[0].byteRange, { start: 1024, end: 66559 });
    assert.equal(parsed.segments[0].initMap?.url, 'https://cdn.example.invalid/vod/init_a.mp4');
    assert.deepEqual(parsed.segments[0].initMap?.byteRange, { start: 0, end: 1023 });
    assert.equal(parsed.segments[0].key?.method, 'AES-128');
    assert.equal(parsed.segments[0].key?.uri, 'https://cdn.example.invalid/vod/keys/k1.bin');
    assert.equal(parsed.segments[0].sequence, 100);
    assert.equal(parsed.segments[0].discontinuitySeq, 2);

    // Segment 1: omitted @offset continues right after segment 0 (66560..132095)
    assert.deepEqual(parsed.segments[1].byteRange, { start: 66560, end: 132095 });

    // Segment 2: after discontinuity -> discontinuitySeq=3, new init_b, rotated key k2 without IV
    assert.equal(parsed.segments[2].discontinuitySeq, 3);
    assert.equal(parsed.segments[2].initMap?.url, 'https://cdn.example.invalid/vod/init_b.mp4');
    assert.equal(parsed.segments[2].key?.uri, 'https://cdn.example.invalid/vod/keys/k2.bin');
    assert.equal(parsed.segments[2].key?.iv, null);

    // Segment 3: METHOD=NONE -> unencrypted
    assert.equal(parsed.segments[3].key, null);
  });

  it('detects and refuses HLS SAMPLE-AES / FairPlay DRM with typed drm_protected error', () => {
    const text = fs.readFileSync(path.join(FIXTURES_DIR, 'hls-drm-sample-aes.m3u8'), 'utf8');
    const parsed = parseHlsManifest(text, 'https://cdn.example.invalid/drm/media.m3u8');

    assert.equal(parsed.drmProtected, true);
    assert.ok(parsed.drmSystems.some((s) => s.toLowerCase().includes('fairplay')));
    assert.throws(
      () => assertNotDrm(parsed),
      (err) => err instanceof DloaderError && err.code === ERROR_CODES.DRM_PROTECTED
    );
  });

  it('parses multi-Period DASH SegmentTemplate + SegmentTimeline with $Number%05d$, $Time$, and $Bandwidth$', () => {
    assert.equal(
      expandDashTemplate('chunk_$RepresentationID$_$Number%05d$_$Time$_$Bandwidth$_$$.m4s', {
        repId: 'v1080',
        number: 7,
        time: 24000,
        bandwidth: 4200000
      }),
      'chunk_v1080_00007_24000_4200000_$.m4s'
    );

    const xml = fs.readFileSync(path.join(FIXTURES_DIR, 'dash-segment-template-timeline.mpd'), 'utf8');
    const parsed = parseDashManifest(xml, 'https://origin.example.invalid/manifest.mpd');

    assert.equal(parsed.drmProtected, false);
    assert.equal(parsed.periodCount, 2);
    assert.equal(parsed.duration, 20);
    assert.equal(parsed.videoTracks.length, 2);
    assert.equal(parsed.audioTracks.length, 1);

    const v1080 = parsed.videoTracks[0];
    assert.equal(v1080.id, 'v1080');
    assert.equal(v1080.initSegment?.url, 'https://cdn.example.invalid/stream/p1/v1080/init.mp4');
    // Period 1 has 3 timeline segments (r="2" -> 3 entries) + Period 2 init + 2 fixed segments = 6 entries
    assert.equal(v1080.segments[0].url, 'https://cdn.example.invalid/stream/p1/v1080/chunk_00001_0.m4s');
    assert.equal(v1080.segments[2].url, 'https://cdn.example.invalid/stream/p1/v1080/chunk_00003_8000.m4s');
    assert.equal(v1080.segments.some((s) => s.url.includes('/p2/v1080/chunk_00002.m4s')), true);

    const audio = parsed.audioTracks[0];
    assert.equal(audio.segments[0].url, 'https://cdn.example.invalid/stream/p1/a128/seg_128000_1.m4s');
  });

  it('parses DASH SegmentList (with mediaRange) and SegmentBase fixtures', () => {
    const xml = fs.readFileSync(path.join(FIXTURES_DIR, 'dash-segment-list-base.mpd'), 'utf8');
    const parsed = parseDashManifest(xml, 'https://cdn.example.invalid/dash/manifest.mpd');

    assert.equal(parsed.videoTracks.length, 1);
    const v = parsed.videoTracks[0];
    assert.equal(v.addressing, 'list');
    assert.equal(v.initSegment?.url, 'https://cdn.example.invalid/dash/video_init.mp4');
    assert.deepEqual(v.initSegment?.byteRange, { start: 0, end: 999 });
    assert.equal(v.segments.length, 3);
    assert.deepEqual(v.segments[0].byteRange, { start: 1000, end: 50999 });
    assert.equal(v.segments[2].byteRange, null);

    assert.equal(parsed.audioTracks.length, 1);
    assert.equal(parsed.audioTracks[0].addressing, 'base');
    assert.equal(parsed.audioTracks[0].segments[0].url, 'https://cdn.example.invalid/dash/audio_full.m4a');
  });

  it('detects and refuses DASH Widevine / PlayReady / CENC ContentProtection with typed drm_protected error', () => {
    const xml = fs.readFileSync(path.join(FIXTURES_DIR, 'dash-drm-widevine.mpd'), 'utf8');
    const parsed = parseDashManifest(xml, 'https://cdn.example.invalid/drm/manifest.mpd');

    assert.equal(parsed.drmProtected, true);
    assert.ok(parsed.drmSystems.some((s) => s.includes('Widevine')));
    assert.ok(parsed.drmSystems.some((s) => s.includes('PlayReady')));
    assert.throws(
      () => assertNotDrm(parsed),
      (err) => err instanceof DloaderError && err.code === ERROR_CODES.DRM_PROTECTED
    );
  });
});

describe('Phase 4 SegmentDownloadEngine integration against real testserver', () => {
  let ts;
  let baseUrl;

  before(async () => {
    ts = createTestServer({ port: 0 });
    const info = await ts.start();
    baseUrl = info.baseUrl;
  });

  after(async () => {
    await ts.stop();
  });

  it('downloads HLS VOD under drop, stall, and throttle faults with exact SHA-256 and honest .ts fallback', async () => {
    for (const [label, cfg] of [
      ['drop', { mode: 'drop', dropKind: 'rst', dropLimit: 2, faultSegment: 3 }],
      ['stall', { mode: 'stall', stallLimit: 1, faultSegment: 4, stallMs: 4000 }],
      ['throttle', { mode: 'throttle', throttleStatus: 429, retryAfterSec: 1, throttleLimit: 1, faultSegment: 2 }]
    ]) {
      ts.resetAll();
      ts.setPathConfig('/hls/vod', { ...cfg, segmentCount: 8, segmentPackets: 128, seed: `vod-${label}` });
      const exp = await (await fetch(`${baseUrl}/hls/vod/expected.json`)).json();

      const { store, engine } = makeEngine(`seg_vod_${label}`, { stallTimeoutMs: 700 });
      let handedOff = null;
      await engine.startJob(
        {
          jobId: `j_${label}`,
          url: `${baseUrl}/hls/vod/master.m3u8`,
          protocol: 'hls',
          filename: `vod_${label}.mp4`,
          connections: 3
        },
        {
          onProgress() {},
          async onReadyForHandoff(_id, payload) { handedOff = payload; },
          async onError(_id, e) { throw new Error(`Unexpected error on ${label}: ${e.errorCode} ${e.errorMessage}`); }
        }
      );

      assert.ok(handedOff, `Expected handoff for ${label}`);
      assert.ok(handedOff.filename.endsWith('.ts'), 'Synthetic non-codec TS should fall back cleanly to .ts');
      assert.ok(handedOff.fallbackWarning.length > 0, 'Fallback warning should be visible to the user');

      const buf = Buffer.from(await handedOff.file.arrayBuffer());
      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      assert.equal(sha, exp.sha256, `Exact SHA-256 mismatch for HLS VOD ${label}`);

      await engine.confirmHandoffComplete(`j_${label}`, buf.length);
      assert.equal(await store.opfs.hasJobDir(`j_${label}`), false, 'OPFS staging cleaned up after confirm');
      await store.close();
    }
  });

  it('downloads HLS AES-128, pauses mid-stream, and resumes ONLY missing segments with exact decrypted SHA-256', async () => {
    ts.resetAll();
    ts.setPathConfig('/hls/aes128', {
      mode: 'slow',
      bps: 128 * 1024,
      segmentCount: 8,
      segmentPackets: 128,
      seed: 'aes-resume'
    });
    const exp = await (await fetch(`${baseUrl}/hls/aes128/expected.json`)).json();

    const { store, engine } = makeEngine('seg_aes_resume');
    let pausedOnce = false;
    let handedOff = null;

    const callbacks = {
      onProgress(_id, snap) {
        if (!pausedOnce && snap.segmentsDone >= 3) {
          pausedOnce = true;
          engine.pauseJob('j_aes', callbacks).catch(() => {});
        }
      },
      async onReadyForHandoff(_id, payload) { handedOff = payload; },
      async onError(_id, e) { throw new Error(`${e.errorCode}: ${e.errorMessage}`); }
    };

    await engine.startJob(
      {
        jobId: 'j_aes',
        url: `${baseUrl}/hls/aes128/media.m3u8`,
        protocol: 'hls',
        filename: 'aes.mp4',
        connections: 1
      },
      callbacks
    );

    assert.equal(pausedOnce, true);
    assert.equal(handedOff, null);

    const mid = (await store.loadOrRecoverJob('j_aes')).record;
    assert.equal(mid?.state, JOB_STATES.PAUSED);
    const doneBefore = mid?.chunks.filter((c) => c.state === 'done').length || 0;
    assert.ok(doneBefore >= 3 && doneBefore < 8, `Expected partial progress, got ${doneBefore}/8`);

    // Speed up and resume -> must fetch only remaining segments!
    ts.setPathConfig('/hls/aes128', { mode: 'range', bps: 0 });
    await engine.resumeJob('j_aes', callbacks);

    assert.ok(handedOff);
    const buf = Buffer.from(await handedOff.file.arrayBuffer());
    assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), exp.sha256);

    const segRequests = ts.getStats().requests.filter((r) => /\/seg-\d+\.ts$/.test(r.path)).length;
    assert.ok(segRequests <= 10, `Expected <= 10 segment fetches across pause/resume (no restart from 0), got ${segRequests}`);
    await store.close();
  });

  it('downloads HLS fMP4 (EXT-X-MAP) and HLS BYTERANGE variants with exact SHA-256', async () => {
    for (const variant of ['fmp4', 'byterange']) {
      ts.resetAll();
      ts.setPathConfig(`/hls/${variant}`, { mode: 'range', segmentCount: 6, segmentPackets: 128, seed: `hls-${variant}` });
      const exp = await (await fetch(`${baseUrl}/hls/${variant}/expected.json`)).json();

      const { store, engine } = makeEngine(`seg_${variant}`);
      let handedOff = null;
      await engine.startJob(
        {
          jobId: `j_${variant}`,
          url: `${baseUrl}/hls/${variant}/media.m3u8`,
          protocol: 'hls',
          filename: `${variant}.mp4`,
          connections: 3
        },
        {
          onProgress() {},
          async onReadyForHandoff(_id, payload) { handedOff = payload; },
          async onError(_id, e) { throw new Error(`${e.errorCode}: ${e.errorMessage}`); }
        }
      );

      assert.ok(handedOff);
      const buf = Buffer.from(await handedOff.file.arrayBuffer());
      assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), exp.sha256, `SHA mismatch for HLS ${variant}`);
      await store.close();
    }
  });

  it('downloads DASH SegmentTemplate under drop fault and recovers crash during handoff with 0 extra bytes', async () => {
    ts.resetAll();
    ts.setPathConfig('/dash/template', {
      mode: 'drop',
      dropKind: 'rst',
      dropLimit: 1,
      faultSegment: 2,
      segmentCount: 6,
      segmentPackets: 128,
      seed: 'dash-tpl'
    });
    const exp = await (await fetch(`${baseUrl}/dash/template/expected.json`)).json();

    const { store, engine } = makeEngine('seg_dash_tpl');
    let handoffCount = 0;
    let lastPayload = null;
    const callbacks = {
      onProgress() {},
      async onReadyForHandoff(_id, payload) {
        handoffCount++;
        lastPayload = payload;
      },
      async onError(_id, e) { throw new Error(`${e.errorCode}: ${e.errorMessage}`); }
    };

    await engine.startJob(
      {
        jobId: 'j_dash',
        url: `${baseUrl}/dash/template/manifest.mpd`,
        protocol: 'dash',
        filename: 'dash_tpl.mp4',
        connections: 3
      },
      callbacks
    );

    assert.equal(handoffCount, 1);
    const bytesAfterFirst = ts.getStats().totalBytesSent;

    // Simulate crash before confirmHandoffComplete -> resume must re-verify & re-assemble with 0 network bytes!
    await engine.resumeJob('j_dash', callbacks);
    assert.equal(handoffCount, 2);
    assert.equal(ts.getStats().totalBytesSent, bytesAfterFirst, 'Zero network bytes on post-handoff crash recovery');

    const buf = Buffer.from(await lastPayload.file.arrayBuffer());
    assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), exp.sha256);

    await engine.confirmHandoffComplete('j_dash', buf.length);
    const doneRec = (await store.loadOrRecoverJob('j_dash')).record;
    assert.equal(doneRec?.state, JOB_STATES.DONE);
    await store.close();
  });

  it('honestly handles live HLS (best-effort capture, resumable=false, saves captured segments on pause)', async () => {
    const segData = [
      Buffer.concat([Buffer.from([0x47]), Buffer.alloc(187, 0x11), Buffer.from([0x47]), Buffer.alloc(187, 0x22), Buffer.from([0x47]), Buffer.alloc(187, 0x33)]),
      Buffer.concat([Buffer.from([0x47]), Buffer.alloc(187, 0x44), Buffer.from([0x47]), Buffer.alloc(187, 0x55), Buffer.from([0x47]), Buffer.alloc(187, 0x66)])
    ];
    const expectedLiveSha = crypto.createHash('sha256').update(Buffer.concat(segData)).digest('hex');

    const mockFetch = async (url) => {
      const u = String(url);
      if (u.endsWith('live.m3u8')) {
        const body = [
          '#EXTM3U',
          '#EXT-X-VERSION:3',
          '#EXT-X-TARGETDURATION:2',
          '#EXT-X-MEDIA-SEQUENCE:10',
          '#EXTINF:2.0,',
          'live-10.ts',
          '#EXTINF:2.0,',
          'live-11.ts'
        ].join('\n');
        return new Response(body, { status: 200 });
      }
      if (u.endsWith('live-10.ts')) return new Response(segData[0], { status: 200 });
      if (u.endsWith('live-11.ts')) return new Response(segData[1], { status: 200 });
      return new Response('Not found', { status: 404 });
    };

    const { store, engine } = makeEngine('seg_live', { fetchFn: mockFetch });
    let sawNotResumable = false;
    let stopped = false;
    let handedOff = null;

    const callbacks = {
      onProgress(_id, snap) {
        if (snap.resumable === false) sawNotResumable = true;
        if (!stopped && snap.segmentsDone >= 2) {
          stopped = true;
          engine.pauseJob('j_live', callbacks).catch(() => {});
        }
      },
      async onReadyForHandoff(_id, payload) { handedOff = payload; },
      async onError(_id, e) { throw new Error(`${e.errorCode}: ${e.errorMessage}`); }
    };

    await engine.startJob(
      {
        jobId: 'j_live',
        url: 'http://127.0.0.1/live/live.m3u8',
        protocol: 'hls',
        filename: 'live.mp4',
        connections: 1
      },
      callbacks
    );

    assert.equal(sawNotResumable, true, 'Live HLS must report resumable=false honestly');
    assert.ok(handedOff, 'Stopping live capture must finalize and hand off captured segments');
    const buf = Buffer.from(await handedOff.file.arrayBuffer());
    assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), expectedLiveSha);
    await store.close();
  });

  it('performs constant-RAM MediaBunny OPFS streaming TS->MP4 remux and dual-track MP4 mux (when ffmpeg is installed)', async (t) => {
    let hasFfmpeg = false;
    try {
      execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
      hasFfmpeg = true;
    } catch {
      hasFfmpeg = false;
    }
    if (!hasFfmpeg) {
      t.skip('ffmpeg not installed on host');
      return;
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dloader-mb-test-'));
    try {
      const tsPath = path.join(tmpDir, 'sample.ts');
      const vMp4Path = path.join(tmpDir, 'video.mp4');
      const aM4aPath = path.join(tmpDir, 'audio.m4a');

      // Generate tiny real 0.5s H.264 + AAC MPEG-TS and split MP4/M4A files
      execFileSync('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'testsrc=duration=0.5:size=160x120:rate=15',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
        '-f', 'mpegts', tsPath
      ], { stdio: 'ignore' });

      execFileSync('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'testsrc=duration=0.5:size=160x120:rate=15',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', vMp4Path
      ], { stdio: 'ignore' });

      execFileSync('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5',
        '-c:a', 'aac', '-vn', aM4aPath
      ], { stdio: 'ignore' });

      const tsBytes = fs.readFileSync(tsPath);
      const mid = Math.floor(tsBytes.length / 2);

      // 1. Test streaming TS -> MP4 remux across 2 staged OPFS segments
      const { opfs, store } = makeEngine('seg_mb_remux');
      await opfs.writeSegmentFile('mb_ts', 'seg_000000.bin', new Uint8Array(tsBytes.subarray(0, mid)));
      await opfs.writeSegmentFile('mb_ts', 'seg_000001.bin', new Uint8Array(tsBytes.subarray(mid)));

      const tsRes = await assembleSegmentJob({
        opfs,
        jobId: 'mb_ts',
        filename: 'real_ts.mp4',
        videoSegments: [
          { filename: 'seg_000000.bin', length: mid },
          { filename: 'seg_000001.bin', length: tsBytes.length - mid }
        ],
        isFmp4: false
      });

      assert.equal(tsRes.remuxed, true, 'Real H.264/AAC TS must remux to MP4 via OPFS StreamTarget');
      assert.equal(tsRes.finalFilename, 'real_ts.mp4');
      assert.equal(tsRes.fallbackWarning, '');
      const remuxFile = await opfs.getStagedFile('mb_ts', tsRes.outputFileName);
      const remuxBuf = Buffer.from(await remuxFile.arrayBuffer());
      assert.ok(remuxBuf.length > 1000 && remuxBuf.subarray(4, 8).toString('ascii') === 'ftyp', 'Output must be valid MP4 (ftyp)');

      // 2. Test dual-track video + audio streaming MP4 mux via OPFS CustomSource + StreamTarget
      const vBytes = fs.readFileSync(vMp4Path);
      const aBytes = fs.readFileSync(aM4aPath);
      await opfs.writeSegmentFile('mb_dual', 'vid_000000.bin', new Uint8Array(vBytes));
      await opfs.writeSegmentFile('mb_dual', 'aud_000000.bin', new Uint8Array(aBytes));

      const dualRes = await assembleSegmentJob({
        opfs,
        jobId: 'mb_dual',
        filename: 'real_dual.mp4',
        videoSegments: [{ filename: 'vid_000000.bin', length: vBytes.length }],
        audioSegments: [{ filename: 'aud_000000.bin', length: aBytes.length }],
        isFmp4: true
      });

      assert.equal(dualRes.remuxed, true, 'Real video+audio tracks must mux via OPFS CustomSource + StreamTarget');
      assert.equal(dualRes.finalFilename, 'real_dual.mp4');
      const dualFile = await opfs.getStagedFile('mb_dual', dualRes.outputFileName);
      const dualBuf = Buffer.from(await dualFile.arrayBuffer());
      assert.ok(dualBuf.length > 1000 && dualBuf.subarray(4, 8).toString('ascii') === 'ftyp', 'Dual mux output must be valid MP4 (ftyp)');

      await store.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
