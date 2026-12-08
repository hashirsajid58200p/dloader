// @ts-check
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { ERROR_CODES, DloaderError } from '../src/shared/errors.js';
import { crc32 } from '../src/storage/crc32.js';
import {
  JournalStore,
  STORE_JOBS,
  STORE_JOBS_BACKUP
} from '../src/storage/journal.js';
import { OpfsStagingStore, RANGE_PAYLOAD_FILENAME } from '../src/storage/opfs.js';
import { DurableJobStore } from '../src/storage/durable-store.js';

/**
 * Fault-injecting in-memory OPFS mock that models separate `dirty` (unflushed) and `durable` (flushed)
 * buffers per file, accurately simulating power-loss crashes before vs. after `flush()`.
 */
function createFaultyOpfsMock() {
  /**
   * @typedef {{ durable: Uint8Array, dirty: Uint8Array }} FileBuf
   * @typedef {{ kind: 'directory', name: string, children: Map<string, any> }} MockDirNode
   * @typedef {{ kind: 'file', name: string, data: FileBuf }} MockFileNode
   */
  /** @type {MockDirNode} */
  const rootNode = { kind: 'directory', name: '', children: new Map() };

  const faults = {
    failOnWrite: /** @type {Error | null} */ (null),
    failOnFlush: /** @type {Error | null} */ (null),
    shortWriteBytes: /** @type {number | null} */ (null),
    maxSliceReadObserved: 0
  };

  /**
   * Simulate abrupt power loss: discard any unflushed (`dirty`) bytes across all files!
   */
  function simulatePowerCut() {
    /** @param {MockDirNode} dir */
    function walk(dir) {
      for (const child of dir.children.values()) {
        if (child.kind === 'directory') walk(child);
        else child.data.dirty = new Uint8Array(child.data.durable);
      }
    }
    walk(rootNode);
  }

  /**
   * Locate a mock file node by path segments for direct corruption injection in tests.
   * @param {string[]} parts
   * @returns {MockFileNode}
   */
  function getFileNode(parts) {
    /** @type {any} */
    let cur = rootNode;
    for (const p of parts) {
      cur = cur.children.get(p);
      if (!cur) throw new Error(`Mock OPFS path not found: ${parts.join('/')}`);
    }
    return cur;
  }

  /** @param {MockFileNode} fileNode */
  function makeFileHandle(fileNode) {
    return {
      name: fileNode.name,
      kind: /** @type {const} */ ('file'),
      async createSyncAccessHandle() {
        let closed = false;
        return {
          truncate(size) {
            if (closed) throw new Error('Handle closed');
            const next = new Uint8Array(size);
            next.set(fileNode.data.dirty.subarray(0, Math.min(size, fileNode.data.dirty.length)));
            fileNode.data.dirty = next;
          },
          write(buf, opts = {}) {
            if (closed) throw new Error('Handle closed');
            if (faults.failOnWrite) {
              const err = faults.failOnWrite;
              faults.failOnWrite = null;
              throw err;
            }
            const src = buf instanceof Uint8Array
              ? buf
              : new Uint8Array(ArrayBuffer.isView(buf) ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : buf);
            const at = opts.at || 0;
            const limit = faults.shortWriteBytes != null ? Math.min(faults.shortWriteBytes, src.byteLength) : src.byteLength;
            if (faults.shortWriteBytes != null) faults.shortWriteBytes = null;
            const end = at + limit;
            if (end > fileNode.data.dirty.length) {
              const grown = new Uint8Array(end);
              grown.set(fileNode.data.dirty);
              fileNode.data.dirty = grown;
            }
            fileNode.data.dirty.set(src.subarray(0, limit), at);
            return limit;
          },
          read(buf, opts = {}) {
            if (closed) throw new Error('Handle closed');
            const dst = buf instanceof Uint8Array
              ? buf
              : new Uint8Array(ArrayBuffer.isView(buf) ? buf.buffer : buf);
            faults.maxSliceReadObserved = Math.max(faults.maxSliceReadObserved, dst.byteLength);
            const at = opts.at || 0;
            const avail = Math.max(0, fileNode.data.durable.length - at);
            const n = Math.min(dst.byteLength, avail);
            if (n > 0) dst.set(fileNode.data.durable.subarray(at, at + n), 0);
            return n;
          },
          flush() {
            if (closed) throw new Error('Handle closed');
            if (faults.failOnFlush) {
              const err = faults.failOnFlush;
              faults.failOnFlush = null;
              throw err;
            }
            fileNode.data.durable = new Uint8Array(fileNode.data.dirty);
          },
          getSize() {
            return fileNode.data.durable.length;
          },
          close() {
            closed = true;
          }
        };
      },
      async getFile() {
        return /** @type {any} */ ({
          name: fileNode.name,
          size: fileNode.data.durable.length,
          async arrayBuffer() {
            return fileNode.data.durable.buffer.slice(0);
          }
        });
      }
    };
  }

  /** @param {MockDirNode} dirNode */
  function makeDirHandle(dirNode) {
    return {
      name: dirNode.name,
      kind: /** @type {const} */ ('directory'),
      async getDirectoryHandle(name, opts = {}) {
        let child = dirNode.children.get(name);
        if (!child) {
          if (!opts.create) throw new Error(`NotFoundError: dir ${name}`);
          child = { kind: 'directory', name, children: new Map() };
          dirNode.children.set(name, child);
        }
        if (child.kind !== 'directory') throw new Error(`TypeMismatchError: ${name}`);
        return makeDirHandle(child);
      },
      async getFileHandle(name, opts = {}) {
        let child = dirNode.children.get(name);
        if (!child) {
          if (!opts.create) throw new Error(`NotFoundError: file ${name}`);
          child = { kind: 'file', name, data: { durable: new Uint8Array(0), dirty: new Uint8Array(0) } };
          dirNode.children.set(name, child);
        }
        if (child.kind !== 'file') throw new Error(`TypeMismatchError: ${name}`);
        return makeFileHandle(child);
      },
      async removeEntry(name) {
        if (!dirNode.children.has(name)) throw new Error(`NotFoundError: ${name}`);
        dirNode.children.delete(name);
      },
      async *entries() {
        for (const [k, v] of dirNode.children.entries()) {
          yield /** @type {[string, any]} */ ([k, v.kind === 'directory' ? makeDirHandle(v) : makeFileHandle(v)]);
        }
      }
    };
  }

  return {
    getRootDir: async () => makeDirHandle(rootNode),
    faults,
    simulatePowerCut,
    getFileNode
  };
}

/** @param {number} len @param {number} seed */
function makeBytes(len, seed) {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = (i * 29 + seed * 17 + 5) & 0xff;
  return out;
}

/**
 * Directly overwrite a record in a given IndexedDB store (bypassing JournalStore checksums) to simulate disk corruption.
 * @param {JournalStore} journal
 * @param {string} storeName
 * @param {any} rawValue
 */
async function corruptStoreRecord(journal, storeName, rawValue) {
  const db = await journal.open();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(rawValue);
    tx.oncomplete = () => resolve(undefined);
    tx.onerror = () => reject(tx.error);
  });
}

describe('Phase 2: Durable storage layer (OPFS + IndexedDB strict journal)', () => {
  it('writes out-of-order range chunks, verifies tail & full streaming CRC32 within bounded slice RAM', async () => {
    const mockOpfs = createFaultyOpfsMock();
    const idb = new IDBFactory();
    const opfs = new OpfsStagingStore({ getRootDir: mockOpfs.getRootDir });
    const journal = new JournalStore({ idbFactory: idb, dbName: 'test_range_ok' });
    const store = new DurableJobStore({
      opfs,
      journal,
      storageMgr: {
        persist: async () => true,
        persisted: async () => false,
        estimate: async () => ({ usage: 0, quota: 1024 * 1024 * 1024 })
      }
    });

    const chunkSize = 64 * 1024;
    const totalSize = chunkSize * 3 + 12345;
    await store.createJob({
      id: 'job_range_1',
      layout: 'range',
      source: { url: 'https://example.com/big.mp4' },
      totalSize,
      chunkSize,
      validators: { etag: '"abc123"', contentLength: totalSize },
      filename: 'big.mp4'
    });

    const c0 = makeBytes(chunkSize, 0);
    const c1 = makeBytes(chunkSize, 1);
    const c2 = makeBytes(chunkSize, 2);
    const c3 = makeBytes(12345, 3);

    // Commit out-of-order (3, 1, 0, 2)
    await store.commitChunk('job_range_1', 3, c3);
    await store.commitChunk('job_range_1', 1, c1);
    await store.commitChunk('job_range_1', 0, c0);
    await store.commitChunk('job_range_1', 2, c2);

    const tailRes = await store.verifyTail('job_range_1', { tailCount: 2, readSliceBytes: 16384 });
    assert.equal(tailRes.ok, true);
    assert.equal(tailRes.invalidatedIndices.length, 0);

    mockOpfs.faults.maxSliceReadObserved = 0;
    const allRes = await store.verifyAll('job_range_1', { readSliceBytes: 16384 });
    assert.equal(allRes.ok, true);
    assert.equal(allRes.verifiedCount, 4);
    assert.equal(allRes.totalBytesVerified, totalSize);
    assert.ok(mockOpfs.faults.maxSliceReadObserved <= 16384, 'Streaming verifyAll must never allocate more than readSliceBytes');

    // Verify staged File matches concatenated bytes
    const file = await store.opfs.getStagedFile('job_range_1');
    const actual = new Uint8Array(await file.arrayBuffer());
    assert.equal(actual.byteLength, totalSize);
    assert.equal(crc32(actual.subarray(0, chunkSize)), crc32(c0));
    assert.equal(crc32(actual.subarray(chunkSize * 3)), crc32(c3));

    await store.close();
  });

  it('never marks a chunk done when a crash happens between OPFS write() and flush()', async () => {
    const mockOpfs = createFaultyOpfsMock();
    const idb = new IDBFactory();
    const store = new DurableJobStore({
      opfs: new OpfsStagingStore({ getRootDir: mockOpfs.getRootDir }),
      journal: new JournalStore({ idbFactory: idb, dbName: 'test_crash_before_flush' }),
      storageMgr: null
    });

    const chunkSize = 32 * 1024;
    await store.createJob({
      id: 'job_crash_flush',
      layout: 'range',
      source: { url: 'https://example.com/v.mp4' },
      totalSize: chunkSize * 2,
      chunkSize,
      filename: 'v.mp4'
    });

    await store.commitChunk('job_crash_flush', 0, makeBytes(chunkSize, 10));

    // Inject crash right on flush() for chunk 1
    mockOpfs.faults.failOnFlush = new Error('Simulated power loss during flush');
    await assert.rejects(() => store.commitChunk('job_crash_flush', 1, makeBytes(chunkSize, 11)));
    mockOpfs.simulatePowerCut();

    const { record } = await store.loadOrRecoverJob('job_crash_flush');
    assert.ok(record);
    assert.equal(record.chunks[0].state, 'done');
    assert.equal(record.chunks[1].state, 'pending', 'Chunk 1 MUST NOT be marked done when flush crashed');

    const vAll = await store.verifyAll('job_crash_flush');
    assert.equal(vAll.ok, false);
    assert.deepEqual(vAll.missingIndices, [1]);
    assert.equal(vAll.corruptIndices.length, 0);

    await store.close();
  });

  it('never marks a chunk done when a crash happens between flush() and IndexedDB commit', async () => {
    const mockOpfs = createFaultyOpfsMock();
    const idb = new IDBFactory();
    let failNextJournalWrite = false;
    const journal = new JournalStore({
      idbFactory: idb,
      dbName: 'test_crash_before_commit',
      onBeforePrimaryWrite() {
        if (failNextJournalWrite) {
          failNextJournalWrite = false;
          throw new Error('Simulated crash right before IDB commit');
        }
      }
    });

    const store = new DurableJobStore({
      opfs: new OpfsStagingStore({ getRootDir: mockOpfs.getRootDir }),
      journal,
      storageMgr: null
    });

    const chunkSize = 32 * 1024;
    await store.createJob({
      id: 'job_crash_commit',
      layout: 'range',
      source: { url: 'https://example.com/v2.mp4' },
      totalSize: chunkSize * 2,
      chunkSize,
      filename: 'v2.mp4'
    });

    await store.commitChunk('job_crash_commit', 0, makeBytes(chunkSize, 1));

    // Bytes flush to OPFS, then crash right before IDB commit
    failNextJournalWrite = true;
    const chunk1Bytes = makeBytes(chunkSize, 2);
    await assert.rejects(() => store.commitChunk('job_crash_commit', 1, chunk1Bytes));

    const afterCrash = await store.loadOrRecoverJob('job_crash_commit');
    assert.equal(afterCrash.record?.chunks[0].state, 'done');
    assert.equal(afterCrash.record?.chunks[1].state, 'pending', 'Journal must still treat chunk 1 as pending');

    // Retry commits cleanly and passes full verification
    await store.commitChunk('job_crash_commit', 1, chunk1Bytes);
    const vAll = await store.verifyAll('job_crash_commit');
    assert.equal(vAll.ok, true);
    assert.equal(vAll.verifiedCount, 2);

    await store.close();
  });

  it('detects half-written / bit-flipped chunks on disk during verifyTail and verifyAll', async () => {
    const mockOpfs = createFaultyOpfsMock();
    const idb = new IDBFactory();
    const store = new DurableJobStore({
      opfs: new OpfsStagingStore({ getRootDir: mockOpfs.getRootDir }),
      journal: new JournalStore({ idbFactory: idb, dbName: 'test_half_written' }),
      storageMgr: null
    });

    const chunkSize = 32 * 1024;
    await store.createJob({
      id: 'job_corrupt_chunk',
      layout: 'range',
      source: { url: 'https://example.com/c.mp4' },
      totalSize: chunkSize * 3,
      chunkSize,
      filename: 'c.mp4'
    });

    await store.commitChunk('job_corrupt_chunk', 0, makeBytes(chunkSize, 1));
    await store.commitChunk('job_corrupt_chunk', 1, makeBytes(chunkSize, 2));
    await store.commitChunk('job_corrupt_chunk', 2, makeBytes(chunkSize, 3));

    // Simulate half-written tail: zero out the second half of chunk 2 on disk directly!
    const fileNode = mockOpfs.getFileNode(['dloader-staging', 'job_corrupt_chunk', RANGE_PAYLOAD_FILENAME]);
    fileNode.data.durable.fill(0, chunkSize * 2 + chunkSize / 2, chunkSize * 3);

    const tailRes = await store.verifyTail('job_corrupt_chunk', { tailCount: 2 });
    assert.equal(tailRes.ok, false);
    assert.deepEqual(tailRes.invalidatedIndices, [2]);

    const { record } = await store.loadOrRecoverJob('job_corrupt_chunk');
    assert.equal(record?.chunks[0].state, 'done');
    assert.equal(record?.chunks[1].state, 'done');
    assert.equal(record?.chunks[2].state, 'pending', 'Corrupted chunk must be downgraded to pending');
    assert.equal(record?.chunks[2].crc32, null);

    // Now corrupt chunk 0 (outside verifyTail window) and confirm verifyAll catches it
    fileNode.data.durable[123] ^= 0xff;
    const allRes = await store.verifyAll('job_corrupt_chunk');
    assert.equal(allRes.ok, false);
    assert.deepEqual(allRes.corruptIndices, [0]);
    assert.deepEqual(allRes.missingIndices, [2]);

    await store.close();
  });

  it('recovers from rolling backup copy when primary journal record is corrupted', async () => {
    const mockOpfs = createFaultyOpfsMock();
    const idb = new IDBFactory();
    const journal = new JournalStore({ idbFactory: idb, dbName: 'test_backup_fallback' });
    const store = new DurableJobStore({
      opfs: new OpfsStagingStore({ getRootDir: mockOpfs.getRootDir }),
      journal,
      storageMgr: null
    });

    const chunkSize = 16 * 1024;
    await store.createJob({
      id: 'job_backup_1',
      layout: 'range',
      source: { url: 'https://example.com/b.mp4' },
      totalSize: chunkSize * 2,
      chunkSize,
      filename: 'b.mp4'
    });
    await store.commitChunk('job_backup_1', 0, makeBytes(chunkSize, 4));

    // Corrupt primary record in `jobs` store (bad CRC32 / garbage)
    await corruptStoreRecord(journal, STORE_JOBS, { id: 'job_backup_1', layout: 'range', chunks: [], recordCrc32: 12345 });

    const recovered = await store.loadOrRecoverJob('job_backup_1');
    assert.equal(recovered.recoveredFrom, 'backup');
    assert.equal(recovered.record?.chunks[0].state, 'done');

    // Subsequent read should now succeed from healed primary
    const second = await store.loadOrRecoverJob('job_backup_1');
    assert.equal(second.recoveredFrom, 'primary');

    await store.close();
  });

  it('rebuilds best-effort journal from OPFS files when BOTH primary and backup journals are corrupted', async () => {
    const mockOpfs = createFaultyOpfsMock();
    const idb = new IDBFactory();
    const journal = new JournalStore({ idbFactory: idb, dbName: 'test_double_corrupt' });
    const store = new DurableJobStore({
      opfs: new OpfsStagingStore({ getRootDir: mockOpfs.getRootDir }),
      journal,
      storageMgr: null
    });

    // 1. Segments layout (HLS/DASH)
    await store.createJob({
      id: 'job_segs_corrupt',
      layout: 'segments',
      source: { url: 'https://example.com/list.m3u8' },
      segmentCount: 3,
      filename: 'video.mp4'
    });
    await store.commitChunk('job_segs_corrupt', 0, makeBytes(12000, 1));
    await store.commitChunk('job_segs_corrupt', 2, makeBytes(14000, 3));

    // Corrupt BOTH primary and backup journal stores
    await corruptStoreRecord(journal, STORE_JOBS, { id: 'job_segs_corrupt', broken: true, recordCrc32: 1 });
    await corruptStoreRecord(journal, STORE_JOBS_BACKUP, { id: 'job_segs_corrupt', broken: true, recordCrc32: 2 });

    const rebuiltSeg = await store.loadOrRecoverJob('job_segs_corrupt');
    assert.equal(rebuiltSeg.recoveredFrom, 'opfs_rebuild');
    assert.equal(rebuiltSeg.record?.layout, 'segments');
    assert.equal(rebuiltSeg.record?.chunks.length, 3);
    assert.equal(rebuiltSeg.record?.chunks[0].state, 'unverified');
    assert.equal(rebuiltSeg.record?.chunks[0].length, 12000);
    assert.equal(rebuiltSeg.record?.chunks[1].state, 'pending');
    assert.equal(rebuiltSeg.record?.chunks[2].state, 'unverified');
    assert.equal(rebuiltSeg.record?.chunks[2].length, 14000);

    // 2. Range layout double-corruption -> rebuilds size-based chunks as `unverified`
    const chunkSize = 32 * 1024;
    await store.createJob({
      id: 'job_range_corrupt',
      layout: 'range',
      source: { url: 'https://example.com/r.mp4' },
      totalSize: chunkSize * 2,
      chunkSize,
      filename: 'r.mp4'
    });
    await store.commitChunk('job_range_corrupt', 0, makeBytes(chunkSize, 8));
    await corruptStoreRecord(journal, STORE_JOBS, { id: 'job_range_corrupt', recordCrc32: 99 });
    await corruptStoreRecord(journal, STORE_JOBS_BACKUP, { id: 'job_range_corrupt', recordCrc32: 99 });

    const rebuiltRange = await store.loadOrRecoverJob('job_range_corrupt', { fallbackChunkSize: chunkSize });
    assert.equal(rebuiltRange.recoveredFrom, 'opfs_rebuild');
    assert.equal(rebuiltRange.record?.layout, 'range');
    assert.equal(rebuiltRange.record?.totalSize, chunkSize * 2);
    assert.ok(rebuiltRange.record?.chunks.every((c) => c.state === 'unverified'));

    // verifyTail downgrades unverified chunks to pending so they are never trusted blindly
    const vt = await store.verifyTail('job_range_corrupt');
    assert.equal(vt.ok, false);
    assert.deepEqual(vt.invalidatedIndices, [0, 1]);

    await store.close();
  });

  it('reports typed quota_exceeded and disk_full errors early and on OPFS QuotaExceededError', async () => {
    const mockOpfs = createFaultyOpfsMock();
    const idb = new IDBFactory();

    // 1. Pre-flight quota_exceeded (> 32 MB free, but < required + margin)
    const storeQuota = new DurableJobStore({
      opfs: new OpfsStagingStore({ getRootDir: mockOpfs.getRootDir }),
      journal: new JournalStore({ idbFactory: idb, dbName: 'test_quota_1' }),
      storageMgr: {
        persist: async () => true,
        estimate: async () => ({ usage: 900 * 1024 * 1024, quota: 1000 * 1024 * 1024 }) // 100 MB free
      }
    });
    await assert.rejects(
      () => storeQuota.createJob({
        id: 'too_big',
        layout: 'range',
        source: { url: 'https://example.com/huge.mp4' },
        totalSize: 500 * 1024 * 1024,
        filename: 'huge.mp4'
      }),
      (err) => err instanceof DloaderError && err.code === ERROR_CODES.QUOTA_EXCEEDED
    );

    // 2. Pre-flight disk_full (< 32 MB free)
    const storeFull = new DurableJobStore({
      opfs: new OpfsStagingStore({ getRootDir: mockOpfs.getRootDir }),
      journal: new JournalStore({ idbFactory: idb, dbName: 'test_quota_2' }),
      storageMgr: {
        persist: async () => true,
        estimate: async () => ({ usage: 990 * 1024 * 1024, quota: 1000 * 1024 * 1024 }) // 10 MB free
      }
    });
    await assert.rejects(
      () => storeFull.createJob({
        id: 'disk_full_job',
        layout: 'range',
        source: { url: 'https://example.com/f.mp4' },
        totalSize: 50 * 1024 * 1024,
        filename: 'f.mp4'
      }),
      (err) => err instanceof DloaderError && err.code === ERROR_CODES.DISK_FULL
    );

    // 3. Runtime QuotaExceededError during OPFS write -> typed error + chunk stays pending
    const storeMid = new DurableJobStore({
      opfs: new OpfsStagingStore({ getRootDir: mockOpfs.getRootDir }),
      journal: new JournalStore({ idbFactory: idb, dbName: 'test_quota_3' }),
      storageMgr: null
    });
    await storeMid.createJob({
      id: 'mid_quota',
      layout: 'range',
      source: { url: 'https://example.com/m.mp4' },
      totalSize: 32768,
      chunkSize: 16384,
      filename: 'm.mp4'
    });
    const qErr = new Error('Storage quota exceeded');
    qErr.name = 'QuotaExceededError';
    mockOpfs.faults.failOnWrite = qErr;
    await assert.rejects(
      () => storeMid.commitChunk('mid_quota', 0, makeBytes(16384, 5)),
      (err) => err instanceof DloaderError && err.code === ERROR_CODES.QUOTA_EXCEEDED
    );
    const rec = await storeMid.loadOrRecoverJob('mid_quota');
    assert.equal(rec.record?.chunks[0].state, 'pending');

    await storeQuota.close();
    await storeFull.close();
    await storeMid.close();
  });
});
