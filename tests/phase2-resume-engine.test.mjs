import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { IDBFactory } from 'fake-indexeddb';

import { runRecoveryPass } from '../src/background/recovery.js';
import { refreshJobUrl } from '../src/background/url-refresh.js';
import { RangeDownloadEngine, resolveHostProfile } from '../src/engine/range-engine.js';
import { SegmentDownloadEngine } from '../src/engine/segment-engine.js';
import { JOB_STATES } from '../src/engine/state-machine.js';
import { describeJobError } from '../src/shared/error-actions.js';
import { DEFAULT_SETTINGS } from '../src/shared/schema.js';
import { DurableJobStore } from '../src/storage/durable-store.js';
import { JournalStore } from '../src/storage/journal.js';
import { OpfsStagingStore } from '../src/storage/opfs.js';
import { createTestServer } from '../tools/testserver/index.mjs';
import { computeDeterministicSha256 } from '../tools/testserver/generator.mjs';

function createMemOpfsRoot() {
  const dirs = new Map();
  const ensureDir = (p) => { if (!dirs.has(p)) dirs.set(p, new Map()); return dirs.get(p); };
  const makeFileHandle = (dirPath, name) => {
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
        return new File([new Uint8Array(files.get(name) || Buffer.alloc(0))], name);
      }
    };
  };
  const makeDirHandle = (dirPath, name) => {
    ensureDir(dirPath);
    return {
      name,
      kind: 'directory',
      async getDirectoryHandle(child, opts = {}) {
        const childPath = dirPath ? `${dirPath}/${child}` : child;
        if (!dirs.has(childPath)) {
          if (!opts.create) { const e = new Error('NotFound'); e.name = 'NotFoundError'; throw e; }
          ensureDir(childPath);
        }
        return makeDirHandle(childPath, child);
      },
      async getFileHandle(child, opts = {}) {
        const files = ensureDir(dirPath);
        if (!files.has(child)) {
          if (!opts.create) { const e = new Error('NotFound'); e.name = 'NotFoundError'; throw e; }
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
        for (const [k] of ensureDir(dirPath).entries()) yield [k, makeFileHandle(dirPath, k)];
        const prefix = dirPath ? `${dirPath}/` : '';
        for (const k of dirs.keys()) {
          if (!k.startsWith(prefix) || k === dirPath) continue;
          const rest = k.slice(prefix.length);
          if (!rest.includes('/')) yield [rest, makeDirHandle(k, rest)];
        }
      }
    };
  };
  return makeDirHandle('', 'root');
}

function makeStore(dbName) {
  const root = createMemOpfsRoot();
  const opfs = new OpfsStagingStore({ getRootDir: async () => root });
  const journal = new JournalStore({ idbFactory: new IDBFactory(), dbName });
  const store = new DurableJobStore({ opfs, journal });
  return { opfs, journal, store };
}

describe('Phase 2 — Resume like a download manager (reproduction tests)', () => {
  let ts;
  let baseUrl;

  before(async () => {
    ts = createTestServer({ port: 0 });
    const started = await ts.start();
    baseUrl = started.baseUrl;
  });

  after(async () => {
    await ts.stop();
  });

  it('Bug 1: auto_resume_recovered defaults to true; recovered jobs auto-resume while user-paused jobs stay paused', async () => {
    assert.equal(DEFAULT_SETTINGS.auto_resume_recovered, true, 'auto_resume_recovered must default to true');

    const jobs = new Map([
      ['j_interrupted', { id: 'j_interrupted', engine: 'browser', status: 'downloading', state: JOB_STATES.DOWNLOADING, userPaused: false }],
      ['j_recovered_prev', { id: 'j_recovered_prev', engine: 'browser', status: 'paused', state: JOB_STATES.PAUSED, recovered: true, userPaused: false }],
      ['j_user_paused', { id: 'j_user_paused', engine: 'browser', status: 'paused', state: JOB_STATES.PAUSED, recovered: false, userPaused: true }]
    ]);

    const autoResumed = [];
    await runRecoveryPass('browser_startup', {
      listJobs: async () => Array.from(jobs.values()),
      updateJob: async (id, patch) => {
        const next = { ...jobs.get(id), ...patch };
        jobs.set(id, next);
        return next;
      },
      getHostHeartbeatState: async () => null,
      isHeartbeatFresh: () => false,
      getSettings: async () => ({ ...DEFAULT_SETTINGS }),
      autoResumeJob: async (id) => { autoResumed.push(id); }
    });

    assert.ok(autoResumed.includes('j_interrupted'), 'Interrupted job must auto-resume by default');
    assert.ok(autoResumed.includes('j_recovered_prev'), 'Previously recovered (non-user-paused) job must auto-resume by default');
    assert.ok(!autoResumed.includes('j_user_paused'), 'User-paused job must STAY paused');
    assert.equal(jobs.get('j_user_paused').status, 'paused');

    // Setting auto_resume_recovered: false turns off auto-resume
    const autoResumedOff = [];
    jobs.set('j_interrupted2', { id: 'j_interrupted2', engine: 'browser', status: 'downloading', state: JOB_STATES.DOWNLOADING, userPaused: false });
    await runRecoveryPass('browser_startup', {
      listJobs: async () => [jobs.get('j_interrupted2')],
      updateJob: async (id, patch) => {
        const next = { ...jobs.get(id), ...patch };
        jobs.set(id, next);
        return next;
      },
      getHostHeartbeatState: async () => null,
      isHeartbeatFresh: () => false,
      getSettings: async () => ({ ...DEFAULT_SETTINGS, auto_resume_recovered: false }),
      autoResumeJob: async (id) => { autoResumedOff.push(id); }
    });
    assert.equal(autoResumedOff.length, 0, 'When auto_resume_recovered is false, recovered jobs stay paused');
  });

  it('Bug 2: Expired link refresh requires user message "Open the video page to continue" when automatic refresh cannot obtain a fresh matching link', async () => {
    const expiredJob = {
      id: 'j_exp_user',
      protocol: 'direct',
      sourceUrl: 'https://video.example.com/watch/123',
      sourceDescriptor: {
        extractor: 'sniffer',
        pageUrl: 'https://video.example.com/watch/123',
        url: 'https://cdn.example.com/signed.mp4?exp=1',
        headers: {},
        params: { tabId: 99 },
        formatSelection: { protocol: 'direct', height: 720, label: '720p', ext: 'mp4' }
      },
      format: { url: 'https://cdn.example.com/signed.mp4?exp=1', protocol: 'direct', ext: 'mp4' },
      validators: { contentLength: 1000000, etag: '"v1"', lastModified: '' }
    };

    // Simulate expired link returning 403 and closed/empty tab media
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(null, { status: 403 });
    try {
      const res = await refreshJobUrl(expiredJob, {
        getTabMedia: async () => []
      });
      assert.equal(res.ok, false);
      assert.match(
        res.errorMessage || '',
        /open the video page to continue/i,
        `Expected "Open the video page to continue", got: "${res.errorMessage}"`
      );
    } finally {
      globalThis.fetch = origFetch;
    }

    const errUi = describeJobError('url_expired');
    assert.match(
      `${errUi.reason} ${errUi.action}`,
      /open the video page to continue/i,
      'url_expired UI guidance must include "Open the video page to continue"'
    );
  });

  it('Bug 3: RangeDownloadEngine and SegmentDownloadEngine honour Retry-After, back off on 429 & 5xx, and lower active connections', async () => {
    const fileSize = 512 * 1024; // 4 chunks of 128 KB
    const fullBody = crypto.randomBytes(fileSize);
    let saw429 = 0;
    let saw502 = 0;
    let requestTimesAfter429 = [];
    let t429 = 0;

    const { store } = makeStore('p2_backoff_range');
    const engine = new RangeDownloadEngine({
      durableStore: store,
      verifyMedia: false,
      stallTimeoutMs: 2000,
      fetchImpl: async (_url, init) => {
        if (init?.method === 'HEAD') {
          return new Response(null, {
            status: 200,
            headers: {
              'content-type': 'video/mp4',
              'content-length': String(fileSize),
              'accept-ranges': 'bytes',
              etag: '"backoff-v1"'
            }
          });
        }
        const range = init?.headers?.Range || init?.headers?.range || '';
        const m = /bytes=(\d+)-(\d+)/.exec(String(range));
        const s = Number(m[1]);
        const e = Number(m[2]);

        if (t429 > 0) requestTimesAfter429.push(Date.now() - t429);

        if (saw429 === 0) {
          saw429++;
          t429 = Date.now();
          return new Response(null, { status: 429, headers: { 'retry-after': '1' } });
        }
        if (saw502 === 0) {
          saw502++;
          return new Response(null, { status: 502 });
        }

        const slice = fullBody.subarray(s, e + 1);
        return new Response(slice, {
          status: 206,
          headers: {
            'content-type': 'video/mp4',
            'content-length': String(slice.length),
            'content-range': `bytes ${s}-${e}/${fileSize}`,
            etag: '"backoff-v1"'
          }
        });
      }
    });

    const observedConnections = [];
    let handedOff = null;
    await engine.startJob(
      {
        jobId: 'j_backoff',
        url: 'https://cdn.example.com/backoff.mp4',
        filename: 'backoff.mp4',
        connections: 4,
        chunkSize: 128 * 1024
      },
      {
        onProgress(_id, snap) {
          if (snap.connections) observedConnections.push(snap.connections);
        },
        async onReadyForHandoff(_id, payload) { handedOff = payload; },
        async onError(_id, e) { throw new Error(`Unexpected error: ${e.errorCode} ${e.errorMessage}`); }
      }
    );

    assert.ok(handedOff, 'Download must succeed after 429 + 502 backoff');
    const minConns = Math.min(...observedConnections);
    assert.ok(minConns < 4, `Connections must step down below 4 on 429/5xx, observed: ${JSON.stringify(observedConnections)}`);
    assert.ok(
      requestTimesAfter429.some((dt) => dt >= 850),
      `Must honour Retry-After: 1s before retrying, got deltas: ${JSON.stringify(requestTimesAfter429)}`
    );
    await store.close();
  });

  it('Bug 4: Range transfer overhead stays strictly under 1.1x across mid-download pause/resume and simulated 24h restart', async () => {
    const size = 4 * 1024 * 1024; // 4 MB
    const prof = resolveHostProfile(size, 'cdn.example.com');
    assert.ok(prof.chunkSize <= 256 * 1024, `Chunk size for 4 MB file must be <= 256 KB to keep overhead < 1.1x (got ${prof.chunkSize})`);

    ts.resetAll();
    ts.setPathConfig('/files/overhead4m.mp4', { mode: 'slow', bps: 1024 * 1024, size, seed: 'p2-overhead' });
    const expectedSha = await computeDeterministicSha256('p2-overhead:v1', size);

    const { store } = makeStore('p2_overhead');
    const engine = new RangeDownloadEngine({
      durableStore: store,
      verifyMedia: false,
      stallTimeoutMs: 2000
    });

    let pausedOnce = false;
    let handedOff = null;
    const callbacks = {
      onProgress(_id, snap) {
        if (!pausedOnce && snap.downloadedBytes >= 1024 * 1024) {
          pausedOnce = true;
          engine.pauseJob('j_ovh');
        }
      },
      async onReadyForHandoff(_id, payload) { handedOff = payload; },
      async onError(_id, e) { throw new Error(`Unexpected error: ${e.errorCode} ${e.errorMessage}`); }
    };

    await engine.startJob(
      {
        jobId: 'j_ovh',
        url: `${baseUrl}/files/overhead4m.mp4`,
        filename: 'overhead4m.mp4',
        connections: 4
      },
      callbacks
    );

    assert.equal(pausedOnce, true, 'Job should have paused mid-download');
    assert.equal(handedOff, null);

    // Simulate resuming 24 hours later
    await store.journal.mutateJob('j_ovh', (cur) => {
      cur.updatedAt = Date.now() - 24 * 60 * 60 * 1000;
      return cur;
    });

    await engine.resumeJob('j_ovh', callbacks);
    assert.ok(handedOff, 'Job must complete after 24h-later resume');
    const outBuf = Buffer.from(await handedOff.file.arrayBuffer());
    const actualSha = crypto.createHash('sha256').update(outBuf).digest('hex');
    assert.equal(actualSha, expectedSha, 'Final SHA-256 must match exactly');

    const totalSent = ts.getStats().totalBytesSent;
    const overhead = totalSent / size;
    assert.ok(overhead < 1.1, `Expected transfer overhead < 1.1x on range-capable server, got ${overhead.toFixed(3)}x (${totalSent}/${size})`);
    await store.close();
  });

  it('Bug 5 (T08): SegmentDownloadEngine recovers from waiting_network even when CDN rejects HEAD probes', async () => {
    const m3u8 = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg0.ts\n#EXT-X-ENDLIST\n';
    const segBytes = new Uint8Array(188 * 4);
    segBytes[0] = 0x47;
    segBytes[188] = 0x47;
    segBytes[376] = 0x47;
    segBytes[564] = 0x47;

    let segFailures = 0;
    let sawGetProbe = false;

    const { store } = makeStore('p2_head_reject_recovery');
    const engine = new SegmentDownloadEngine({
      durableStore: store,
      verifyMedia: false,
      networkPollMs: 100,
      stallTimeoutMs: 1000,
      fetchFn: async (url, init) => {
        const u = String(url);
        if (u.endsWith('.m3u8')) {
          return new Response(m3u8, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
        }
        // CDN rejects all HEAD probes with a network/CORS TypeError
        if (init?.method === 'HEAD') {
          throw new TypeError('Failed to fetch (HEAD blocked by CDN)');
        }
        // First 2 GET attempts simulate transient network drop to trigger waiting_network
        if (segFailures < 2) {
          segFailures++;
          throw new TypeError('Failed to fetch (transient drop)');
        }
        const range = init?.headers?.Range || init?.headers?.range || '';
        if (range === 'bytes=0-0') {
          sawGetProbe = true;
          return new Response(segBytes.subarray(0, 1), {
            status: 206,
            headers: { 'content-type': 'video/mp2t', 'content-range': `bytes 0-0/${segBytes.length}` }
          });
        }
        return new Response(segBytes, {
          status: 200,
          headers: { 'content-type': 'video/mp2t', 'content-length': String(segBytes.length) }
        });
      }
    });

    let handedOff = null;
    const jobPromise = engine.startJob(
      { jobId: 'j_t08', url: 'https://cdn.example.com/t08/index.m3u8', protocol: 'hls', filename: 't08.mp4' },
      {
        onProgress() {},
        async onReadyForHandoff(_id, payload) { handedOff = payload; },
        async onError(_id, e) { throw new Error(`Unexpected error: ${e.errorCode} ${e.errorMessage}`); }
      }
    );

    const outcome = await Promise.race([
      jobPromise.then(() => 'finished'),
      new Promise((r) => setTimeout(() => { engine.cancelJob('j_t08'); r('stuck_in_waiting_network'); }, 2500))
    ]);

    assert.equal(outcome, 'finished', 'Engine must recover via GET Range fallback instead of getting stuck in waiting_network when HEAD is blocked');
    assert.equal(sawGetProbe, true, 'Must fall back to GET Range: bytes=0-0 probe when HEAD fails');
    assert.ok(handedOff, 'Download must complete after network recovery');
    await store.close();
  });

  it('Bug 6: Content script registers a scoped beforeunload close warning while a tab download is active', () => {
    const contentSrc = fs.readFileSync(new URL('../src/content/index.js', import.meta.url), 'utf8');
    assert.match(contentSrc, /addEventListener\(['"]beforeunload['"]/, 'src/content/index.js should warn on tab close when an active download was started on that tab');
  });

  it('Bug 7: Concurrent resumeJob calls on the same job must be single-flight (zero duplicate chunk fetches)', async () => {
    const fileSize = 512 * 1024;
    const fullBody = crypto.randomBytes(fileSize);
    const seenRanges = [];

    const { store } = makeStore('p2_concurrent_resume');
    const engine = new RangeDownloadEngine({
      durableStore: store,
      verifyMedia: false,
      fetchImpl: async (_url, init) => {
        if (init?.method === 'HEAD') {
          return new Response(null, {
            status: 200,
            headers: { 'content-type': 'video/mp4', 'content-length': String(fileSize), 'accept-ranges': 'bytes', etag: '"r1"' }
          });
        }
        const range = String(init?.headers?.Range || init?.headers?.range || '');
        const m = /bytes=(\d+)-(\d+)/.exec(range);
        const s = Number(m[1]);
        const e = Number(m[2]);
        seenRanges.push(`${s}-${e}`);
        const slice = fullBody.subarray(s, e + 1);
        return new Response(slice, {
          status: 206,
          headers: { 'content-type': 'video/mp4', 'content-length': String(slice.length), 'content-range': `bytes ${s}-${e}/${fileSize}`, etag: '"r1"' }
        });
      }
    });

    await store.init();
    await store.createJob({
      id: 'j_race',
      layout: 'range',
      source: { url: 'https://cdn.example.com/race.mp4', headers: {} },
      totalSize: fileSize,
      resumable: true,
      validators: { contentLength: fileSize, etag: '"r1"', lastModified: '' },
      chunkSize: 128 * 1024,
      filename: 'race.mp4',
      title: 'race.mp4',
      host: 'cdn.example.com',
      ext: 'mp4',
      protocol: 'direct',
      connections: 2
    });
    // Mark chunk 0 done on disk, leave chunks 1..3 pending
    await store.commitChunk('j_race', 0, new Uint8Array(fullBody.subarray(0, 128 * 1024)));

    let handoffs = 0;
    const cb = {
      onProgress() {},
      async onReadyForHandoff() { handoffs++; },
      async onError(_id, e) { throw new Error(`${e.errorCode}: ${e.errorMessage}`); }
    };

    // Fire TWO concurrent resumeJob calls (simulating browser_startup + host_respawn race!)
    await Promise.all([
      engine.resumeJob('j_race', cb),
      engine.resumeJob('j_race', cb)
    ]);

    assert.equal(handoffs, 1, `Expected single handoff, got ${handoffs}`);
    assert.equal(seenRanges.length, 3, `Expected exactly 3 remaining chunks fetched once, got ${seenRanges.length}: ${JSON.stringify(seenRanges)}`);
    await store.close();
  });

  it('Bug 8: Concurrent openRangeHandle calls share a single exclusive SyncAccessHandle (no NoModificationAllowedError retries)', async () => {
    let activeHandles = 0;
    let createCalls = 0;
    const exclusiveRoot = {
      name: 'root',
      kind: 'directory',
      async getDirectoryHandle() { return exclusiveRoot; },
      async getFileHandle() {
        return {
          name: 'payload.bin',
          kind: 'file',
          async createSyncAccessHandle() {
            createCalls++;
            await new Promise((r) => setTimeout(r, 15));
            if (activeHandles > 0) {
              const e = new Error('Access Handles cannot be created if there is another open Access Handle');
              e.name = 'NoModificationAllowedError';
              throw e;
            }
            activeHandles++;
            return {
              getSize() { return 0; },
              truncate() {},
              write(buf) { return buf.byteLength; },
              read() { return 0; },
              flush() {},
              close() { activeHandles--; }
            };
          },
          async getFile() { return new File([], 'payload.bin'); }
        };
      },
      async removeEntry() {},
      async *entries() {}
    };

    const opfs = new OpfsStagingStore({ getRootDir: async () => exclusiveRoot });
    const handles = await Promise.all([
      opfs.openRangeHandle('j_excl', { totalSize: 4096 }),
      opfs.openRangeHandle('j_excl', { totalSize: 4096 }),
      opfs.openRangeHandle('j_excl', { totalSize: 4096 }),
      opfs.openRangeHandle('j_excl', { totalSize: 4096 })
    ]);
    assert.equal(createCalls, 1, `Must call createSyncAccessHandle exactly once, got ${createCalls}`);
    assert.equal(handles[0], handles[1]);
    assert.equal(handles[1], handles[2]);
    opfs.closeRangeHandle('j_excl');
  });
});
