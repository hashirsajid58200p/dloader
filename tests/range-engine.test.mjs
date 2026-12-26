// @ts-check
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { createTestServer } from '../tools/testserver/index.mjs';
import { computeDeterministicSha256 } from '../tools/testserver/generator.mjs';
import { ERROR_CODES } from '../src/shared/errors.js';
import { createSha256, createMd5, parseServerDigestHeader } from '../src/storage/digests.js';
import { JournalStore } from '../src/storage/journal.js';
import { OpfsStagingStore } from '../src/storage/opfs.js';
import { DurableJobStore } from '../src/storage/durable-store.js';
import { assertTransition, canTransition, JOB_STATES } from '../src/engine/state-machine.js';
import { SpeedMeter, TokenBucketLimiter } from '../src/engine/rate-limiter.js';
import { parseContentRange, parseRetryAfterMs, RangeDownloadEngine } from '../src/engine/range-engine.js';

/** Minimal in-memory OPFS mock for fast Node integration tests against the real HTTP testserver. */
function createMemOpfsRoot() {
  const root = { kind: 'directory', name: '', children: new Map() };
  function makeFileHandle(node) {
    return {
      name: node.name,
      kind: /** @type {const} */ ('file'),
      async createSyncAccessHandle() {
        return {
          truncate(size) {
            const next = new Uint8Array(size);
            next.set(node.buf.subarray(0, Math.min(size, node.buf.length)));
            node.buf = next;
          },
          write(buf, opts = {}) {
            const src = buf instanceof Uint8Array
              ? buf
              : new Uint8Array(ArrayBuffer.isView(buf) ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : buf);
            const at = opts.at || 0;
            const end = at + src.byteLength;
            if (end > node.buf.length) {
              const grown = new Uint8Array(end);
              grown.set(node.buf);
              node.buf = grown;
            }
            node.buf.set(src, at);
            return src.byteLength;
          },
          read(buf, opts = {}) {
            const dst = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
            const at = opts.at || 0;
            const n = Math.min(dst.byteLength, Math.max(0, node.buf.length - at));
            if (n > 0) dst.set(node.buf.subarray(at, at + n), 0);
            return n;
          },
          flush() {},
          getSize() { return node.buf.length; },
          close() {}
        };
      },
      async getFile() {
        return /** @type {any} */ ({
          name: node.name,
          size: node.buf.length,
          async arrayBuffer() { return node.buf.buffer.slice(0); }
        });
      }
    };
  }
  function makeDirHandle(dir) {
    return {
      name: dir.name,
      kind: /** @type {const} */ ('directory'),
      async getDirectoryHandle(name, opts = {}) {
        let c = dir.children.get(name);
        if (!c) {
          if (!opts.create) throw new Error('NotFoundError');
          c = { kind: 'directory', name, children: new Map() };
          dir.children.set(name, c);
        }
        return makeDirHandle(c);
      },
      async getFileHandle(name, opts = {}) {
        let c = dir.children.get(name);
        if (!c) {
          if (!opts.create) throw new Error('NotFoundError');
          c = { kind: 'file', name, buf: new Uint8Array(0) };
          dir.children.set(name, c);
        }
        return makeFileHandle(c);
      },
      async removeEntry(name) { dir.children.delete(name); },
      async *entries() {
        for (const [k, v] of dir.children.entries()) {
          yield /** @type {[string, any]} */ ([k, v.kind === 'directory' ? makeDirHandle(v) : makeFileHandle(v)]);
        }
      }
    };
  }
  return async () => makeDirHandle(root);
}

describe('Phase 3 primitives: state machine, token-bucket limiter, streaming digests', () => {
  it('enforces explicit state transitions and rejects illegal jumps', () => {
    assert.equal(canTransition(JOB_STATES.QUEUED, JOB_STATES.DOWNLOADING), true);
    assert.equal(canTransition(JOB_STATES.DOWNLOADING, JOB_STATES.VERIFYING), true);
    assert.equal(canTransition(JOB_STATES.VERIFYING, JOB_STATES.HANDOFF), true);
    assert.equal(canTransition(JOB_STATES.HANDOFF, JOB_STATES.DONE), true);
    assert.equal(canTransition(JOB_STATES.QUEUED, JOB_STATES.DONE), false);
    assert.equal(canTransition(JOB_STATES.DONE, JOB_STATES.DOWNLOADING), false);
    assert.throws(() => assertTransition(JOB_STATES.QUEUED, JOB_STATES.DONE));
  });

  it('enforces live bandwidth limits in TokenBucketLimiter and respects AbortSignal', async () => {
    const limiter = new TokenBucketLimiter(512 * 1024); // 512 KB/s
    // Drain initial burst (512 KB) then consume 256 KB -> should take ~400-550ms
    await limiter.consume(512 * 1024);
    const t0 = Date.now();
    await limiter.consume(256 * 1024);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed >= 350, `Expected >= 350ms throttle, got ${elapsed}ms`);

    // Live unthrottle via setLimit(0) wakes immediately
    const slow = new TokenBucketLimiter(1024);
    await slow.consume(1024);
    const p = slow.consume(256 * 1024);
    setTimeout(() => slow.setLimit(0), 30);
    await p;

    // AbortSignal cancels wait cleanly
    const ac = new AbortController();
    const slow2 = new TokenBucketLimiter(1024);
    await slow2.consume(1024);
    const p2 = slow2.consume(256 * 1024, ac.signal);
    setTimeout(() => ac.abort(), 30);
    await assert.rejects(() => p2);

    const meter = new SpeedMeter(2000);
    meter.record(100000);
    assert.ok(meter.getBytesPerSec() > 0);
  });

  it('computes streaming SHA-256 and MD5 identically to node:crypto and parses server digest headers', () => {
    const sample = crypto.randomBytes(200003); // intentionally unaligned size
    const sha = createSha256();
    const md5 = createMd5();
    for (let pos = 0; pos < sample.length; pos += 1373) {
      const slice = sample.subarray(pos, Math.min(sample.length, pos + 1373));
      sha.update(slice);
      md5.update(slice);
    }
    assert.equal(sha.hex(), crypto.createHash('sha256').update(sample).digest('hex'));
    assert.equal(md5.hex(), crypto.createHash('md5').update(sample).digest('hex'));

    const shaB64 = crypto.createHash('sha256').update(sample).digest('base64');
    const md5B64 = crypto.createHash('md5').update(sample).digest('base64');
    assert.equal(parseServerDigestHeader({ 'repr-digest': `sha-256=:${shaB64}:` })?.algorithm, 'sha-256');
    assert.equal(parseServerDigestHeader({ 'x-goog-hash': `crc32c=AAAA, md5=${md5B64}` })?.algorithm, 'md5');
    assert.equal(parseServerDigestHeader({ etag: '"d41d8cd98f00b204e9800998ecf8427e"' })?.algorithm, 'md5');
    assert.equal(parseServerDigestHeader({ etag: 'W/"d41d8cd98f00b204e9800998ecf8427e"' }), null);
    assert.equal(parseServerDigestHeader({ etag: '"d41d8cd98f00b204e9800998ecf8427e-4"' }), null);

    assert.deepEqual(parseContentRange('bytes 0-1023/4096'), { start: 0, end: 1023, total: 4096 });
    assert.equal(parseRetryAfterMs('2'), 2000);
  });
});

describe('Phase 3 RangeDownloadEngine integration against real testserver', () => {
  /** @type {ReturnType<typeof createTestServer>} */
  let ts;
  let baseUrl = '';

  before(async () => {
    ts = createTestServer({ port: 0 });
    const started = await ts.start();
    baseUrl = started.baseUrl;
  });

  after(async () => {
    await ts.stop();
  });

  function makeEngine(name, extra = {}) {
    const store = new DurableJobStore({
      opfs: new OpfsStagingStore({ getRootDir: createMemOpfsRoot() }),
      journal: new JournalStore({ idbFactory: new IDBFactory(), dbName: name }),
      storageMgr: null
    });
    const engine = new RangeDownloadEngine({
      durableStore: store,
      stallTimeoutMs: 700,
      networkProbeIntervalMs: 150,
      verifyMedia: false,
      ...extra
    });
    return { store, engine };
  }

  it('survives drop (RST), stall, throttle (429 Retry-After), and no-range (honestly reported) with exact SHA-256', async () => {
    const size = 1024 * 1024; // 1 MB (4 chunks of 256 KB)

    // 1. Drop (TCP RST mid-chunk)
    {
      ts.resetAll();
      ts.setPathConfig('/files/drop.mp4', { mode: 'drop', dropKind: 'rst', dropLimit: 2, dropAt: 100000, size, seed: 'drop1' });
      const expected = await computeDeterministicSha256('drop1:v1', size);
      const { store, engine } = makeEngine('eng_drop');
      let handedOff = null;
      await engine.startJob(
        { jobId: 'j_drop', url: `${baseUrl}/files/drop.mp4`, filename: 'drop.mp4', connections: 2, chunkSize: 256 * 1024 },
        {
          onProgress() {},
          async onReadyForHandoff(_id, p) { handedOff = p; },
          async onError(_id, e) { throw new Error(e.errorMessage); }
        }
      );
      assert.ok(handedOff);
      const buf = Buffer.from(await handedOff.file.arrayBuffer());
      assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), expected);
      // OPFS staging MUST still exist until confirmHandoffComplete
      assert.equal(await store.opfs.hasJobDir('j_drop'), true);
      await engine.confirmHandoffComplete('j_drop', buf.length);
      assert.equal(await store.opfs.hasJobDir('j_drop'), false);
      await store.close();
    }

    // 2. Stall mid-body -> stall watchdog aborts and retries cleanly
    {
      ts.resetAll();
      ts.setPathConfig('/files/stall.mp4', { mode: 'stall', stallLimit: 1, stallAfterBytes: 65536, stallMs: 10000, size, seed: 'stall1' });
      const expected = await computeDeterministicSha256('stall1:v1', size);
      const { store, engine } = makeEngine('eng_stall');
      let handedOff = null;
      await engine.startJob(
        { jobId: 'j_stall', url: `${baseUrl}/files/stall.mp4`, filename: 'stall.mp4', connections: 2, chunkSize: 256 * 1024 },
        {
          onProgress() {},
          async onReadyForHandoff(_id, p) { handedOff = p; },
          async onError(_id, e) { throw new Error(e.errorMessage); }
        }
      );
      assert.ok(handedOff);
      const buf = Buffer.from(await handedOff.file.arrayBuffer());
      assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), expected);
      await store.close();
    }

    // 3. Throttle 429 with Retry-After: 1s
    {
      ts.resetAll();
      ts.setPathConfig('/files/th.mp4', { mode: 'throttle', throttleStatus: 429, retryAfterSec: 1, throttleLimit: 2, size, seed: 'th1' });
      const expected = await computeDeterministicSha256('th1:v1', size);
      const { store, engine } = makeEngine('eng_throttle');
      let handedOff = null;
      await engine.startJob(
        { jobId: 'j_th', url: `${baseUrl}/files/th.mp4`, filename: 'th.mp4', connections: 2, chunkSize: 256 * 1024 },
        {
          onProgress() {},
          async onReadyForHandoff(_id, p) { handedOff = p; },
          async onError(_id, e) { throw new Error(e.errorMessage); }
        }
      );
      assert.ok(handedOff);
      const buf = Buffer.from(await handedOff.file.arrayBuffer());
      assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), expected);
      await store.close();
    }

    // 4. Range-less server (always 200) -> marks resumable: false honestly and streams to OPFS
    {
      ts.resetAll();
      ts.setPathConfig('/files/nr.mp4', { mode: 'no-range', size, seed: 'nr1' });
      const expected = await computeDeterministicSha256('nr1:v1', size);
      const { store, engine } = makeEngine('eng_norange');
      let handedOff = null;
      let sawResumableFalse = false;
      await engine.startJob(
        { jobId: 'j_nr', url: `${baseUrl}/files/nr.mp4`, filename: 'nr.mp4', connections: 4, chunkSize: 256 * 1024 },
        {
          onProgress(_id, snap) { if (snap.resumable === false) sawResumableFalse = true; },
          async onReadyForHandoff(_id, p) { handedOff = p; },
          async onError(_id, e) { throw new Error(e.errorMessage); }
        }
      );
      assert.equal(sawResumableFalse, true, 'Must report resumable=false honestly');
      assert.ok(handedOff);
      const buf = Buffer.from(await handedOff.file.arrayBuffer());
      assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), expected);
      await store.close();
    }
  });

  it('detects ETag change mid-download, reports validator_changed visibly, and re-fetches v2 cleanly', async () => {
    const size = 1024 * 1024;
    ts.resetAll();
    // Mutate ETag after 2 requests (probe + chunk 0 -> chunk 1 sees v2 ETag!)
    ts.setPathConfig('/files/ec.mp4', { mode: 'etag-change', changeAfterRequests: 2, size, seed: 'ec1' });
    const expectedV2 = await computeDeterministicSha256('ec1:v2', size);

    const { store, engine } = makeEngine('eng_etag');
    let handedOff = null;
    let sawValidatorReason = false;
    await engine.startJob(
      { jobId: 'j_ec', url: `${baseUrl}/files/ec.mp4`, filename: 'ec.mp4', connections: 1, chunkSize: 256 * 1024 },
      {
        onProgress(_id, snap) {
          if (snap.errorCode === ERROR_CODES.VALIDATOR_CHANGED || snap.restartReason === ERROR_CODES.VALIDATOR_CHANGED) {
            sawValidatorReason = true;
          }
        },
        async onReadyForHandoff(_id, p) { handedOff = p; },
        async onError(_id, e) { throw new Error(e.errorMessage); }
      }
    );

    assert.equal(sawValidatorReason, true, 'User must see explicit validator_changed reason');
    assert.ok(handedOff);
    assert.equal(handedOff.restartReason, ERROR_CODES.VALIDATOR_CHANGED);
    const buf = Buffer.from(await handedOff.file.arrayBuffer());
    assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), expectedV2, 'Final file must match v2 cleanly (never mixed v1+v2)');
    await store.close();
  });

  it('pauses mid-download and resumes ONLY missing chunks without restarting from zero', async () => {
    const size = 1024 * 1024; // 4 chunks of 256 KB
    ts.resetAll();
    ts.setPathConfig('/files/pr.mp4', { mode: 'slow', bps: 512 * 1024, size, seed: 'pr1' });
    const expected = await computeDeterministicSha256('pr1:v1', size);

    const { store, engine } = makeEngine('eng_pause');
    let pausedOnce = false;
    let handedOff = null;

    const callbacks = {
      onProgress(_id, snap) {
        if (!pausedOnce && snap.segmentsDone >= 1) {
          pausedOnce = true;
          engine.pauseJob('j_pr', callbacks).catch(() => {});
        }
      },
      async onReadyForHandoff(_id, p) { handedOff = p; },
      async onError(_id, e) { throw new Error(e.errorMessage); }
    };

    await engine.startJob(
      { jobId: 'j_pr', url: `${baseUrl}/files/pr.mp4`, filename: 'pr.mp4', connections: 1, chunkSize: 256 * 1024 },
      callbacks
    );

    assert.equal(pausedOnce, true, 'Job should have paused after >= 1 chunk committed');
    assert.equal(handedOff, null);

    const midRec = (await store.loadOrRecoverJob('j_pr')).record;
    assert.equal(midRec?.state, JOB_STATES.PAUSED);
    const doneBeforeResume = midRec?.chunks.filter((c) => c.state === 'done').length || 0;
    assert.ok(doneBeforeResume >= 1 && doneBeforeResume < 4);

    // Clear speed cap and resume -> must only fetch remaining chunks!
    ts.setPathConfig('/files/pr.mp4', { mode: 'range', bps: 0 });
    await engine.resumeJob('j_pr', callbacks);

    assert.ok(handedOff);
    const buf = Buffer.from(await handedOff.file.arrayBuffer());
    assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), expected);

    const st = ts.getStats();
    const overhead = st.totalBytesSent / size;
    assert.ok(overhead <= 1.35, `Expected resume overhead <= 1.35x (no restart from 0), got ${overhead.toFixed(3)}x`);
    await store.close();
  });

  it('transitions cleanly to needs_refresh (url_expired) on 403/410', async () => {
    const size = 256 * 1024;
    ts.resetAll();
    ts.setPathConfig('/files/exp.mp4', { mode: 'expire', expireStatus: 410, size, seed: 'exp1' });
    const expiredPath = ts.signUrl('/files/exp.mp4', -1000); // already expired!

    const { store, engine } = makeEngine('eng_expire');
    let errResult = null;
    await engine.startJob(
      { jobId: 'j_exp', url: `${baseUrl}${expiredPath}`, filename: 'exp.mp4', connections: 1, chunkSize: 128 * 1024 },
      {
        onProgress() {},
        async onReadyForHandoff() { throw new Error('Should not complete'); },
        async onError(_id, e) { errResult = e; }
      }
    );

    assert.ok(errResult);
    assert.equal(errResult.state, JOB_STATES.NEEDS_REFRESH);
    assert.equal(errResult.errorCode, ERROR_CODES.URL_EXPIRED);
    await store.close();
  });

  it('recovers cleanly from crash during handoff state without re-downloading chunks', async () => {
    const size = 512 * 1024;
    ts.resetAll();
    ts.setPathConfig('/files/ho.mp4', { mode: 'range', size, seed: 'ho1' });
    const expected = await computeDeterministicSha256('ho1:v1', size);

    const { store, engine } = makeEngine('eng_handoff_crash');
    let handoffCount = 0;
    let lastHandedOff = null;
    const callbacks = {
      onProgress() {},
      async onReadyForHandoff(_id, p) {
        handoffCount++;
        lastHandedOff = p;
        // Simulate crash before confirmHandoffComplete on first attempt!
      },
      async onError(_id, e) { throw new Error(e.errorMessage); }
    };

    await engine.startJob(
      { jobId: 'j_ho', url: `${baseUrl}/files/ho.mp4`, filename: 'ho.mp4', connections: 2, chunkSize: 128 * 1024 },
      callbacks
    );

    assert.equal(handoffCount, 1);
    const recAfterCrash = (await store.loadOrRecoverJob('j_ho')).record;
    assert.equal(recAfterCrash?.state, JOB_STATES.HANDOFF);

    const bytesBeforeResume = ts.getStats().totalBytesSent;

    // Relaunch / resume from handoff state: must re-verify and re-handoff with ZERO new network bytes
    await engine.resumeJob('j_ho', callbacks);
    assert.equal(handoffCount, 2);
    assert.equal(ts.getStats().totalBytesSent, bytesBeforeResume, 'Zero bytes should be re-fetched when resuming from handoff');

    const buf = Buffer.from(await lastHandedOff.file.arrayBuffer());
    assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), expected);

    await engine.confirmHandoffComplete('j_ho', callbacks);
    const doneRec = (await store.loadOrRecoverJob('j_ho')).record;
    assert.equal(doneRec?.state, JOB_STATES.DONE);

    // Calling resumeJob again on a DONE job must be an idempotent no-op
    await engine.resumeJob('j_ho', callbacks);
    assert.equal(handoffCount, 2);
    await store.close();
  });
});
