// @ts-check
// Durable Storage Coordinator (OPFS + IndexedDB Strict Journal + Verification & Recovery Primitives).
//
// NON-NEGOTIABLE WRITE ORDERING RULE (enforced exclusively here):
//   1. Write bytes to OPFS (`SyncAccessHandle.write`)
//   2. `handle.flush()` (durable flush to storage)
//   3. Compute CRC32 of the exact bytes written
//   4. Commit the chunk completion record to IndexedDB with `durability: 'strict'`
//
// No other code path in the codebase may transition a chunk to `state: 'done'`.

import { DloaderError, ERROR_CODES } from '../shared/errors.js';
import { createCrc32, crc32 } from './crc32.js';
import {
  JOURNAL_SCHEMA_VERSION,
  JournalStore
} from './journal.js';
import {
  OpfsStagingStore,
  RANGE_PAYLOAD_FILENAME,
  parseSegmentFilename,
  segmentFilename
} from './opfs.js';
import { assertStorageSpace, ensurePersistentStorage } from './quota.js';

export const DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB
export const DEFAULT_VERIFY_SLICE_BYTES = 256 * 1024; // 256 KB streaming buffer

/**
 * Build a fixed-size chunk table for a Range download.
 * @param {number} totalSize
 * @param {number} [chunkSize]
 * @returns {import('./journal.js').ChunkRecord[]}
 */
export function buildRangeChunkTable(totalSize, chunkSize = DEFAULT_CHUNK_SIZE) {
  if (!Number.isFinite(totalSize) || totalSize <= 0) return [];
  const step = Math.max(1024, chunkSize);
  const count = Math.ceil(totalSize / step);
  const now = Date.now();
  /** @type {import('./journal.js').ChunkRecord[]} */
  const chunks = [];
  for (let i = 0; i < count; i++) {
    const offset = i * step;
    const length = Math.min(step, totalSize - offset);
    chunks.push({
      index: i,
      offset,
      length,
      state: 'pending',
      attempts: 0,
      crc32: null,
      updatedAt: now
    });
  }
  return chunks;
}

/**
 * Build a chunk table for a segment-based download (HLS/DASH).
 * @param {number} segmentCount
 * @param {string} [prefix]
 * @returns {import('./journal.js').ChunkRecord[]}
 */
export function buildSegmentChunkTable(segmentCount, prefix = 'seg') {
  const now = Date.now();
  /** @type {import('./journal.js').ChunkRecord[]} */
  const chunks = [];
  for (let i = 0; i < segmentCount; i++) {
    chunks.push({
      index: i,
      offset: 0,
      length: 0,
      state: 'pending',
      attempts: 0,
      crc32: null,
      filename: segmentFilename(i, prefix),
      updatedAt: now
    });
  }
  return chunks;
}

export class DurableJobStore {
  /**
   * @param {{
   *   opfs?: OpfsStagingStore,
   *   journal?: JournalStore,
   *   storageMgr?: import('./quota.js').StorageManagerLike | null,
   *   quotaMarginBytes?: number
   * }} [opts]
   */
  constructor(opts = {}) {
    this.opfs = opts.opfs || new OpfsStagingStore();
    this.journal = opts.journal || new JournalStore();
    this._storageMgr = opts.storageMgr;
    this._quotaMarginBytes = opts.quotaMarginBytes;
    this._persistRequested = false;
  }

  /**
   * Replace the StorageManager used for pre-flight quota checks (chaos / unit tests only).
   * @param {import('./quota.js').StorageManagerLike | null | undefined} storageMgr
   */
  setStorageManager(storageMgr) {
    this._storageMgr = storageMgr;
  }

  /**
   * Request persistent storage once on startup/first write and open IndexedDB.
   * @returns {Promise<{ supported: boolean, persisted: boolean }>}
   */
  async init() {
    await this.journal.open();
    if (!this._persistRequested) {
      this._persistRequested = true;
      return await ensurePersistentStorage(this._storageMgr);
    }
    return { supported: true, persisted: true };
  }

  /**
   * Create and initialize a new durable job (checks quota, preallocates OPFS file for range layout,
   * and commits the initial journal record).
   * @param {{
   *   id: string,
   *   layout: 'range' | 'segments',
   *   source: import('./journal.js').SourceDescriptor,
   *   totalSize?: number | null,
   *   resumable?: boolean,
   *   validators?: Partial<import('./journal.js').ValidatorSet>,
   *   chunkSize?: number,
   *   segmentCount?: number,
   *   segmentPrefix?: string,
   *   filename: string,
   *   title?: string,
   *   host?: string,
   *   ext?: string,
   *   protocol?: string,
   *   speedLimitBps?: number,
   *   connections?: number
   * }} spec
   * @returns {Promise<import('./journal.js').JournalJobRecord>}
   */
  async createJob(spec) {
    await this.init();

    const totalSize = spec.totalSize != null && spec.totalSize > 0 ? spec.totalSize : null;
    if (totalSize != null) {
      await assertStorageSpace(totalSize, {
        storageMgr: this._storageMgr,
        marginBytes: this._quotaMarginBytes
      });
    }

    const chunks = spec.layout === 'range'
      ? (totalSize != null ? buildRangeChunkTable(totalSize, spec.chunkSize) : [])
      : buildSegmentChunkTable(spec.segmentCount || 0, spec.segmentPrefix || 'seg');

    const now = Date.now();
    /** @type {import('./journal.js').JournalJobRecord} */
    const record = {
      id: spec.id,
      schemaVersion: JOURNAL_SCHEMA_VERSION,
      layout: spec.layout,
      source: spec.source,
      totalSize,
      resumable: spec.resumable !== false,
      validators: {
        contentLength: spec.validators?.contentLength ?? totalSize,
        etag: spec.validators?.etag || '',
        lastModified: spec.validators?.lastModified || '',
        digest: spec.validators?.digest || ''
      },
      chunks,
      state: 'queued',
      errorCode: '',
      errorMessage: '',
      filename: spec.filename,
      title: spec.title || spec.filename,
      host: spec.host || '',
      ext: spec.ext || 'mp4',
      protocol: spec.protocol || (spec.layout === 'range' ? 'direct' : 'hls'),
      speedLimitBps: spec.speedLimitBps || 0,
      connections: spec.connections || 4,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      seq: 0
    };

    // Preallocate OPFS range file before journaling so disk exhaustion fails early
    if (spec.layout === 'range') {
      await this.opfs.openRangeHandle(spec.id, { totalSize });
    } else {
      await this.opfs.getJobDir(spec.id, true);
    }

    return await this.journal.putJob(record);
  }

  /**
   * THE ONLY AUTHORIZED PATH to mark a chunk `done`.
   * Strict write order:
   *   1. Write bytes to OPFS (`SyncAccessHandle.write`)
   *   2. `flush()` bytes to durable storage
   *   3. Compute CRC32 over the exact bytes written
   *   4. Commit the chunk record (`state: 'done'`, `crc32`, `length`) in IndexedDB (`durability: 'strict'`)
   *
   * If a crash or error happens at steps 1, 2, or 3, the journal is NOT updated (chunk remains non-done).
   * If a crash happens at step 4, OPFS bytes are on disk and journal still marks chunk pending/downloading,
   * so recovery cleanly re-writes or re-verifies it — never falsely claiming `done`.
   *
   * @param {string} jobId
   * @param {number} chunkIndex
   * @param {Uint8Array} bytes
   * @param {{ segmentName?: string }} [opts]
   * @returns {Promise<import('./journal.js').JournalJobRecord>}
   */
  async commitChunk(jobId, chunkIndex, bytes, opts = {}) {
    if (!(bytes instanceof Uint8Array)) {
      throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, 'commitChunk requires a Uint8Array payload');
    }

    const { record } = await this.journal.readJobWithIntegrity(jobId);
    if (!record) {
      throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, `Cannot commit chunk: journal missing for ${jobId}`);
    }

    const chunkMeta = record.chunks[chunkIndex];
    if (!chunkMeta) {
      throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, `Invalid chunk index ${chunkIndex} for job ${jobId}`);
    }

    // Step 1 & 2: Write bytes to OPFS and flush durably BEFORE computing/committing journal state
    let segFile = chunkMeta.filename || opts.segmentName || segmentFilename(chunkIndex);
    if (record.layout === 'range') {
      if (chunkMeta.length > 0 && bytes.byteLength !== chunkMeta.length) {
        throw new DloaderError(
          ERROR_CODES.STORAGE_CORRUPT,
          `Chunk ${chunkIndex} byte length mismatch: expected ${chunkMeta.length}, got ${bytes.byteLength}`
        );
      }
      await this.opfs.writeRangeChunk(jobId, chunkMeta.offset, bytes, { totalSize: record.totalSize });
    } else {
      await this.opfs.writeSegmentFile(jobId, segFile, bytes);
    }

    // Step 3: Compute CRC32 of the exact bytes flushed to OPFS
    const checksum = crc32(bytes);
    const now = Date.now();

    // Step 4: Commit journal record with durability: 'strict'
    return await this.journal.mutateJob(jobId, (cur) => {
      const target = cur.chunks[chunkIndex];
      if (!target) {
        throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, `Chunk ${chunkIndex} vanished during commit`);
      }
      target.length = bytes.byteLength;
      target.crc32 = checksum;
      target.state = 'done';
      if (cur.layout === 'segments') {
        target.filename = segFile;
      }
      target.updatedAt = now;
      return cur;
    });
  }

  /**
   * Load a job from the journal, degrading safely on corruption:
   *   1. Primary `jobs` store (CRC32-verified)
   *   2. Rolling `jobs_backup` store (CRC32-verified; heals primary on hit)
   *   3. Best-effort rebuild from OPFS staging files (all discovered chunks marked `unverified`,
   *      so verification/resume never silently loses staged data or trusts unverified bytes)
   *
   * @param {string} jobId
   * @param {{ fallbackChunkSize?: number }} [opts]
   * @returns {Promise<{ record: import('./journal.js').JournalJobRecord | null, recoveredFrom: 'primary' | 'backup' | 'opfs_rebuild' | 'none' }>}
   */
  async loadOrRecoverJob(jobId, opts = {}) {
    await this.journal.open();
    const res = await this.journal.readJobWithIntegrity(jobId);

    if (res.source === 'primary' && res.record) {
      return { record: res.record, recoveredFrom: 'primary' };
    }

    if (res.source === 'backup' && res.record) {
      // Heal primary from intact rolling backup copy
      const healed = await this.journal.putJob(res.record);
      return { record: healed, recoveredFrom: 'backup' };
    }

    // Both primary and backup are unreadable/missing -> attempt size-based rebuild from OPFS files
    const files = await this.opfs.inspectJobFiles(jobId);
    if (files.length === 0) {
      return { record: null, recoveredFrom: 'none' };
    }

    const now = Date.now();
    const payloadFile = files.find((f) => f.name === RANGE_PAYLOAD_FILENAME);
    /** @type {import('./journal.js').JournalJobRecord} */
    let rebuilt;

    if (payloadFile) {
      const chunkSize = opts.fallbackChunkSize || DEFAULT_CHUNK_SIZE;
      const chunks = buildRangeChunkTable(payloadFile.size, chunkSize).map((c) => ({
        ...c,
        state: /** @type {const} */ ('unverified'),
        crc32: null,
        updatedAt: now
      }));
      rebuilt = {
        id: jobId,
        schemaVersion: JOURNAL_SCHEMA_VERSION,
        layout: 'range',
        source: { url: '' },
        totalSize: payloadFile.size,
        resumable: true,
        validators: { contentLength: payloadFile.size, etag: '', lastModified: '' },
        chunks,
        state: 'paused',
        errorCode: '',
        errorMessage: 'Journal rebuilt from OPFS; chunks require verification',
        filename: `${jobId}.bin`,
        title: jobId,
        host: '',
        ext: 'bin',
        protocol: 'direct',
        speedLimitBps: 0,
        connections: 4,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        seq: 0
      };
    } else {
      const segEntries = files
        .map((f) => ({ file: f, parsed: parseSegmentFilename(f.name) }))
        .filter((x) => x.parsed !== null)
        .sort((a, b) => (a.parsed?.index || 0) - (b.parsed?.index || 0));

      const maxIdx = segEntries.length > 0 ? (segEntries[segEntries.length - 1].parsed?.index ?? 0) : -1;
      /** @type {import('./journal.js').ChunkRecord[]} */
      const chunks = [];
      const byIndex = new Map(segEntries.map((x) => [x.parsed?.index, x.file]));
      for (let i = 0; i <= maxIdx; i++) {
        const hit = byIndex.get(i);
        chunks.push({
          index: i,
          offset: 0,
          length: hit ? hit.size : 0,
          state: hit && hit.size > 0 ? 'unverified' : 'pending',
          attempts: 0,
          crc32: null,
          filename: hit ? hit.name : segmentFilename(i),
          updatedAt: now
        });
      }

      rebuilt = {
        id: jobId,
        schemaVersion: JOURNAL_SCHEMA_VERSION,
        layout: 'segments',
        source: { url: '' },
        totalSize: null,
        resumable: true,
        validators: { contentLength: null, etag: '', lastModified: '' },
        chunks,
        state: 'paused',
        errorCode: '',
        errorMessage: 'Journal rebuilt from OPFS; segments require verification',
        filename: `${jobId}.mp4`,
        title: jobId,
        host: '',
        ext: 'mp4',
        protocol: 'hls',
        speedLimitBps: 0,
        connections: 4,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        seq: 0
      };
    }

    const saved = await this.journal.putJob(rebuilt);
    return { record: saved, recoveredFrom: 'opfs_rebuild' };
  }

  /**
   * Stream-verify a single chunk on disk against its journaled length and CRC32 (constant RAM).
   * @param {import('./journal.js').JournalJobRecord} record
   * @param {import('./journal.js').ChunkRecord} chunk
   * @param {number} sliceBytes
   * @returns {Promise<boolean>}
   */
  async _verifyChunkOnDisk(record, chunk, sliceBytes) {
    if (chunk.crc32 == null || chunk.length <= 0) return false;
    const hasher = createCrc32();
    let bytesRead = 0;

    try {
      if (record.layout === 'range') {
        bytesRead = await this.opfs.streamReadRange(
          record.id,
          chunk.offset,
          chunk.length,
          (slice) => { hasher.update(slice); },
          { sliceBytes }
        );
      } else {
        const fname = chunk.filename || segmentFilename(chunk.index);
        bytesRead = await this.opfs.streamReadSegment(
          record.id,
          fname,
          (slice) => { hasher.update(slice); },
          { sliceBytes }
        );
      }
    } catch {
      return false;
    }

    if (bytesRead !== chunk.length) return false;
    return hasher.digest() === chunk.crc32;
  }

  /**
   * Recovery primitive: re-read and CRC-check the most recently written chunks (the ones near a crash),
   * plus any `downloading` or `unverified` chunks. Never loads the full file into memory.
   * Downgrades any failed/corrupt/unverified chunk to `pending` in the journal.
   *
   * @param {string} jobId
   * @param {{ tailCount?: number, readSliceBytes?: number }} [opts]
   * @returns {Promise<{ ok: boolean, recoveredFrom: string, verifiedIndices: number[], invalidatedIndices: number[] }>}
   */
  async verifyTail(jobId, opts = {}) {
    const tailCount = Math.max(1, opts.tailCount ?? 4);
    const sliceBytes = opts.readSliceBytes || DEFAULT_VERIFY_SLICE_BYTES;

    const { record, recoveredFrom } = await this.loadOrRecoverJob(jobId);
    if (!record) {
      return { ok: false, recoveredFrom, verifiedIndices: [], invalidatedIndices: [] };
    }

    // Select most recently updated `done` chunks plus all `downloading` / `unverified` chunks
    const recentDone = record.chunks
      .filter((c) => c.state === 'done')
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, tailCount);

    const suspect = record.chunks.filter((c) => c.state === 'downloading' || c.state === 'unverified');
    const toCheckMap = new Map();
    for (const c of [...recentDone, ...suspect]) toCheckMap.set(c.index, c);

    /** @type {number[]} */
    const verifiedIndices = [];
    /** @type {number[]} */
    const invalidatedIndices = [];

    for (const chunk of toCheckMap.values()) {
      const valid = chunk.state === 'done' && await this._verifyChunkOnDisk(record, chunk, sliceBytes);
      if (valid) {
        verifiedIndices.push(chunk.index);
      } else {
        invalidatedIndices.push(chunk.index);
      }
    }

    if (invalidatedIndices.length > 0) {
      const invalidSet = new Set(invalidatedIndices);
      const now = Date.now();
      await this.journal.mutateJob(jobId, (cur) => {
        for (const c of cur.chunks) {
          if (invalidSet.has(c.index)) {
            c.state = 'pending';
            c.crc32 = null;
            c.updatedAt = now;
          }
        }
        return cur;
      });
    }

    verifiedIndices.sort((a, b) => a - b);
    invalidatedIndices.sort((a, b) => a - b);

    return {
      ok: invalidatedIndices.length === 0,
      recoveredFrom,
      verifiedIndices,
      invalidatedIndices
    };
  }

  /**
   * Recovery & pre-assembly primitive: full streaming CRC32 pass over every chunk in order.
   * Reads in fixed `readSliceBytes` slices (default 256 KB) so RAM stays constant even for 10 GB files.
   * Downgrades any corrupt chunk to `pending` in the journal.
   *
   * @param {string} jobId
   * @param {{ readSliceBytes?: number, onChunkVerified?: (done: number, total: number) => void }} [opts]
   * @returns {Promise<{ ok: boolean, verifiedCount: number, missingIndices: number[], corruptIndices: number[], totalBytesVerified: number }>}
   */
  async verifyAll(jobId, opts = {}) {
    const sliceBytes = opts.readSliceBytes || DEFAULT_VERIFY_SLICE_BYTES;
    const { record } = await this.loadOrRecoverJob(jobId);
    if (!record) {
      return {
        ok: false,
        verifiedCount: 0,
        missingIndices: [],
        corruptIndices: [],
        totalBytesVerified: 0
      };
    }

    let verifiedCount = 0;
    let totalBytesVerified = 0;
    /** @type {number[]} */
    const missingIndices = [];
    /** @type {number[]} */
    const corruptIndices = [];

    for (let i = 0; i < record.chunks.length; i++) {
      const chunk = record.chunks[i];
      if (chunk.state !== 'done') {
        missingIndices.push(chunk.index);
        continue;
      }
      const valid = await this._verifyChunkOnDisk(record, chunk, sliceBytes);
      if (valid) {
        verifiedCount++;
        totalBytesVerified += chunk.length;
        opts.onChunkVerified?.(verifiedCount, record.chunks.length);
      } else {
        corruptIndices.push(chunk.index);
      }
    }

    if (corruptIndices.length > 0) {
      const corruptSet = new Set(corruptIndices);
      const now = Date.now();
      await this.journal.mutateJob(jobId, (cur) => {
        for (const c of cur.chunks) {
          if (corruptSet.has(c.index)) {
            c.state = 'pending';
            c.crc32 = null;
            c.updatedAt = now;
          }
        }
        return cur;
      });
    }

    const sizeMatches = record.layout !== 'range' || record.totalSize == null || totalBytesVerified === record.totalSize;
    return {
      ok: missingIndices.length === 0 && corruptIndices.length === 0 && sizeMatches && record.chunks.length > 0,
      verifiedCount,
      missingIndices,
      corruptIndices,
      totalBytesVerified
    };
  }

  /**
   * Delete staged OPFS files for a job (only call after final file is verified or job is cancelled).
   * @param {string} jobId
   * @returns {Promise<void>}
   */
  async cleanupStaging(jobId) {
    await this.opfs.removeJobDir(jobId);
  }

  /**
   * Remove both OPFS staging data and journal entries for a cancelled/removed job.
   * @param {string} jobId
   * @returns {Promise<void>}
   */
  async removeJob(jobId) {
    await this.opfs.removeJobDir(jobId);
    await this.journal.deleteJob(jobId);
  }

  /**
   * Close all open OPFS handles and the IndexedDB journal cleanly.
   */
  async close() {
    this.opfs.closeAll();
    await this.journal.close();
  }
}
