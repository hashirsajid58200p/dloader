// @ts-check
// OPFS Staging Layer (Worker-only FileSystemSyncAccessHandle for crash-safe disk writes).
//
// Layout:
// - Root: `dloader-staging/<safeJobId>/`
// - Range downloads:    one preallocated file `payload.bin` written at exact chunk offsets.
// - Segment downloads:  one file per segment `seg_000000.bin` (and optional `init.bin` / `audio_seg_000000.bin`).
//
// Why this layout?
// - Range downloads avoid creating hundreds of small files and allow O(1) zero-copy `File` handoff
//   to `URL.createObjectURL(file)` / `chrome.downloads.download` without ever copying or holding
//   multi-GB payloads in RAM.
// - Segment downloads (HLS/DASH) have variable/unknown per-segment byte sizes prior to fetch,
//   so one file per segment guarantees atomic per-segment writes, clean segment-level resume,
//   and zero offset shifting when segments arrive out of order.

import { classifyStorageError, DloaderError, ERROR_CODES } from '../shared/errors.js';

export const OPFS_STAGING_ROOT = 'dloader-staging';
export const RANGE_PAYLOAD_FILENAME = 'payload.bin';
export const ASSEMBLED_OUTPUT_FILENAME = 'assembled.out';

/**
 * @typedef {Object} SyncAccessHandleLike
 * @property {(size: number) => void} truncate
 * @property {(buf: ArrayBufferView | ArrayBuffer, opts?: { at?: number }) => number} write
 * @property {(buf: ArrayBufferView | ArrayBuffer, opts?: { at?: number }) => number} read
 * @property {() => void} flush
 * @property {() => number} getSize
 * @property {() => void} close
 */

/**
 * @typedef {Object} FileHandleLike
 * @property {string} name
 * @property {'file'} kind
 * @property {() => Promise<SyncAccessHandleLike>} createSyncAccessHandle
 * @property {() => Promise<File>} getFile
 */

/**
 * @typedef {Object} DirHandleLike
 * @property {string} name
 * @property {'directory'} kind
 * @property {(name: string, opts?: { create?: boolean }) => Promise<DirHandleLike>} getDirectoryHandle
 * @property {(name: string, opts?: { create?: boolean }) => Promise<FileHandleLike>} getFileHandle
 * @property {(name: string, opts?: { recursive?: boolean }) => Promise<void>} removeEntry
 * @property {() => AsyncIterable<[string, FileHandleLike | DirHandleLike]>} entries
 */

/**
 * Sanitize a job ID into a safe OPFS directory entry name.
 * @param {string} jobId
 * @returns {string}
 */
export function safeJobDirName(jobId) {
  return String(jobId || 'job').replace(/[^a-zA-Z0-9_.-]/g, '_');
}

/**
 * Format deterministic segment filename (`seg_000000.bin`, or with optional track prefix).
 * @param {number} index
 * @param {string} [prefix]
 * @returns {string}
 */
export function segmentFilename(index, prefix = 'seg') {
  const safePrefix = String(prefix || 'seg').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${safePrefix}_${String(index).padStart(6, '0')}.bin`;
}

/**
 * Parse a segment filename back into `{ prefix, index }`, or null if it doesn't match.
 * @param {string} name
 * @returns {{ prefix: string, index: number } | null}
 */
export function parseSegmentFilename(name) {
  const m = /^([a-zA-Z0-9_-]+)_(\d{6})\.bin$/.exec(name);
  if (!m) return null;
  return { prefix: m[1], index: Number.parseInt(m[2], 10) };
}

export class OpfsStagingStore {
  /**
   * @param {{
   *   getRootDir?: () => Promise<DirHandleLike>,
   *   estimateStorage?: () => Promise<{ quota?: number, usage?: number }>
   * }} [opts]
   */
  constructor(opts = {}) {
    /** @type {() => Promise<DirHandleLike>} */
    this._getRootDir = opts.getRootDir || (async () => {
      if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
        throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, 'OPFS navigator.storage.getDirectory() unavailable');
      }
      return /** @type {any} */ (await navigator.storage.getDirectory());
    });
    /** @type {(() => Promise<{ quota?: number, usage?: number }>) | null} */
    this._estimateStorage = opts.estimateStorage || (
      typeof navigator !== 'undefined' && typeof navigator.storage?.estimate === 'function'
        ? () => navigator.storage.estimate()
        : null
    );
    /** @type {Map<string, SyncAccessHandleLike>} */
    this._openRangeHandles = new Map();
    /** @type {Map<string, Promise<SyncAccessHandleLike>>} */
    this._openingRangeHandles = new Map();
  }

  /**
   * Check whether enough free storage quota is available before starting, while writing,
   * or before creating the final assembled/handoff copy.
   * Throws typed `DISK_FULL` when available space is below `requiredBytes + safetyMarginBytes`.
   * @param {number} requiredBytes
   * @param {{ safetyMarginBytes?: number, label?: string }} [opts]
   * @returns {Promise<{ ok: true, availableBytes: number | null, quotaBytes: number | null }>}
   */
  async checkAvailableSpace(requiredBytes, opts = {}) {
    if (!this._estimateStorage) {
      return { ok: true, availableBytes: null, quotaBytes: null };
    }
    const need = Math.max(0, Number(requiredBytes) || 0);
    const margin = Math.max(0, Number(opts.safetyMarginBytes) || 0);
    const label = opts.label || 'download';

    let est;
    try {
      est = await this._estimateStorage();
    } catch {
      return { ok: true, availableBytes: null, quotaBytes: null };
    }
    if (!est || !Number.isFinite(est.quota) || (est.quota || 0) <= 0) {
      return { ok: true, availableBytes: null, quotaBytes: null };
    }

    const quota = Number(est.quota);
    const usage = Math.max(0, Number(est.usage) || 0);
    const available = Math.max(0, quota - usage);
    const totalNeeded = need + margin;

    if (totalNeeded > 0 && available < totalNeeded) {
      const fmtMb = (b) => `${(b / (1024 * 1024)).toFixed(1)} MB`;
      throw new DloaderError(
        ERROR_CODES.DISK_FULL,
        `Not enough free disk space for ${label}: need ${fmtMb(totalNeeded)}, only ${fmtMb(available)} available`,
        { details: { requiredBytes: totalNeeded, availableBytes: available, quotaBytes: quota } }
      );
    }

    return { ok: true, availableBytes: available, quotaBytes: quota };
  }

  /**
   * @param {boolean} [create]
   * @returns {Promise<DirHandleLike>}
   */
  async _getStagingRoot(create = true) {
    try {
      const root = await this._getRootDir();
      return await root.getDirectoryHandle(OPFS_STAGING_ROOT, { create });
    } catch (err) {
      throw classifyStorageError(err, 'OPFS root access failed');
    }
  }

  /**
   * @param {string} jobId
   * @param {boolean} [create]
   * @returns {Promise<DirHandleLike>}
   */
  async getJobDir(jobId, create = true) {
    try {
      const staging = await this._getStagingRoot(create);
      return await staging.getDirectoryHandle(safeJobDirName(jobId), { create });
    } catch (err) {
      throw classifyStorageError(err, `OPFS job directory failed (${jobId})`);
    }
  }

  /**
   * Check whether a job staging directory currently exists on disk.
   * @param {string} jobId
   * @returns {Promise<boolean>}
   */
  async hasJobDir(jobId) {
    try {
      await this.getJobDir(jobId, false);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Open (or reuse) a FileSystemSyncAccessHandle for a range job's `payload.bin`.
   * Optionally preallocates `totalSize` bytes via `truncate(totalSize)` + `flush()`.
   * @param {string} jobId
   * @param {{ totalSize?: number | null }} [opts]
   * @returns {Promise<SyncAccessHandleLike>}
   */
  async openRangeHandle(jobId, opts = {}) {
    const existing = this._openRangeHandles.get(jobId);
    if (existing) return existing;

    const inFlight = this._openingRangeHandles.get(jobId);
    if (inFlight) return await inFlight;

    const openPromise = (async () => {
      try {
        const dir = await this.getJobDir(jobId, true);
        const fh = await dir.getFileHandle(RANGE_PAYLOAD_FILENAME, { create: true });
        const handle = await fh.createSyncAccessHandle();
        if (opts.totalSize != null && opts.totalSize > 0) {
          const currentSize = handle.getSize();
          if (currentSize < opts.totalSize) {
            handle.truncate(opts.totalSize);
            handle.flush();
          }
        }
        this._openRangeHandles.set(jobId, handle);
        return handle;
      } catch (err) {
        throw classifyStorageError(err, `OPFS openRangeHandle failed (${jobId})`);
      } finally {
        this._openingRangeHandles.delete(jobId);
      }
    })();

    this._openingRangeHandles.set(jobId, openPromise);
    return await openPromise;
  }

  /**
   * Close any cached SyncAccessHandle for a range job (flushes before closing).
   * @param {string} jobId
   */
  closeRangeHandle(jobId) {
    const handle = this._openRangeHandles.get(jobId);
    if (!handle) return;
    this._openRangeHandles.delete(jobId);
    try {
      handle.flush();
    } catch {
      // ignore on close
    }
    try {
      handle.close();
    } catch {
      // ignore
    }
  }

  /**
   * Write bytes at an exact byte offset into the range job's `payload.bin`, then `flush()`.
   * Verifies every byte was written (`written === bytes.byteLength`).
   * @param {string} jobId
   * @param {number} offset
   * @param {Uint8Array} bytes
   * @param {{ totalSize?: number | null }} [opts]
   * @returns {Promise<number>}
   */
  async writeRangeChunk(jobId, offset, bytes, opts = {}) {
    const handle = await this.openRangeHandle(jobId, opts);
    try {
      let writtenTotal = 0;
      while (writtenTotal < bytes.byteLength) {
        const view = bytes.subarray(writtenTotal);
        const n = handle.write(view, { at: offset + writtenTotal });
        if (!Number.isFinite(n) || n <= 0) {
          throw new DloaderError(
            ERROR_CODES.STORAGE_CORRUPT,
            `Short OPFS write at offset ${offset + writtenTotal}: wrote ${n} bytes`
          );
        }
        writtenTotal += n;
      }
      handle.flush();
      return writtenTotal;
    } catch (err) {
      throw classifyStorageError(err, `OPFS writeRangeChunk failed (${jobId} @ ${offset})`);
    }
  }

  /**
   * Stream-read a byte slice `[offset, offset + length)` from a range job's `payload.bin`
   * in bounded chunks (default 256 KB) without loading the entire file into RAM.
   * @param {string} jobId
   * @param {number} offset
   * @param {number} length
   * @param {(slice: Uint8Array) => void | Promise<void>} onSlice
   * @param {{ sliceBytes?: number }} [opts]
   * @returns {Promise<number>} total bytes actually read
   */
  async streamReadRange(jobId, offset, length, onSlice, opts = {}) {
    const sliceBytes = Math.max(4096, opts.sliceBytes || 256 * 1024);
    const hadOpen = this._openRangeHandles.has(jobId);
    let handle = this._openRangeHandles.get(jobId) || null;

    try {
      if (!handle) {
        const dir = await this.getJobDir(jobId, false);
        const fh = await dir.getFileHandle(RANGE_PAYLOAD_FILENAME, { create: false });
        handle = await fh.createSyncAccessHandle();
      }

      const fileSize = handle.getSize();
      if (offset >= fileSize) return 0;
      const maxReadable = Math.min(length, fileSize - offset);
      const buf = new Uint8Array(Math.min(sliceBytes, maxReadable));

      let pos = 0;
      while (pos < maxReadable) {
        const toRead = Math.min(buf.byteLength, maxReadable - pos);
        const view = toRead === buf.byteLength ? buf : buf.subarray(0, toRead);
        const n = handle.read(view, { at: offset + pos });
        if (n <= 0) break;
        await onSlice(n === view.byteLength ? view : view.subarray(0, n));
        pos += n;
      }
      return pos;
    } catch (err) {
      throw classifyStorageError(err, `OPFS streamReadRange failed (${jobId} @ ${offset})`);
    } finally {
      if (!hadOpen && handle) {
        try {
          handle.close();
        } catch {
          // ignore
        }
      }
    }
  }

  /**
   * Write an entire segment into its own OPFS file (`seg_000000.bin`), `truncate`, `flush`, and `close`.
   * @param {string} jobId
   * @param {string} fileName
   * @param {Uint8Array} bytes
   * @returns {Promise<number>}
   */
  async writeSegmentFile(jobId, fileName, bytes) {
    /** @type {SyncAccessHandleLike | null} */
    let handle = null;
    try {
      const dir = await this.getJobDir(jobId, true);
      const fh = await dir.getFileHandle(fileName, { create: true });
      handle = await fh.createSyncAccessHandle();
      handle.truncate(0);
      let writtenTotal = 0;
      while (writtenTotal < bytes.byteLength) {
        const view = bytes.subarray(writtenTotal);
        const n = handle.write(view, { at: writtenTotal });
        if (!Number.isFinite(n) || n <= 0) {
          throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, `Short segment write for ${fileName}`);
        }
        writtenTotal += n;
      }
      handle.flush();
      return writtenTotal;
    } catch (err) {
      throw classifyStorageError(err, `OPFS writeSegmentFile failed (${jobId}/${fileName})`);
    } finally {
      if (handle) {
        try {
          handle.close();
        } catch {
          // ignore
        }
      }
    }
  }

  /**
   * Stream-read a segment file in bounded slices (default 256 KB) without holding whole files in RAM.
   * @param {string} jobId
   * @param {string} fileName
   * @param {(slice: Uint8Array) => void | Promise<void>} onSlice
   * @param {{ sliceBytes?: number }} [opts]
   * @returns {Promise<number>}
   */
  async streamReadSegment(jobId, fileName, onSlice, opts = {}) {
    const sliceBytes = Math.max(4096, opts.sliceBytes || 256 * 1024);
    /** @type {SyncAccessHandleLike | null} */
    let handle = null;
    try {
      const dir = await this.getJobDir(jobId, false);
      const fh = await dir.getFileHandle(fileName, { create: false });
      handle = await fh.createSyncAccessHandle();
      const total = handle.getSize();
      if (total <= 0) return 0;

      const buf = new Uint8Array(Math.min(sliceBytes, total));
      let pos = 0;
      while (pos < total) {
        const toRead = Math.min(buf.byteLength, total - pos);
        const view = toRead === buf.byteLength ? buf : buf.subarray(0, toRead);
        const n = handle.read(view, { at: pos });
        if (n <= 0) break;
        await onSlice(n === view.byteLength ? view : view.subarray(0, n));
        pos += n;
      }
      return pos;
    } catch (err) {
      throw classifyStorageError(err, `OPFS streamReadSegment failed (${jobId}/${fileName})`);
    } finally {
      if (handle) {
        try {
          handle.close();
        } catch {
          // ignore
        }
      }
    }
  }

  /**
   * Read an exact byte slice `[offset, offset + length)` from a staged segment file.
   * Used by the constant-RAM MediaBunny CustomSource reader.
   * @param {string} jobId
   * @param {string} fileName
   * @param {number} offset
   * @param {number} length
   * @returns {Promise<Uint8Array>}
   */
  async readSegmentSlice(jobId, fileName, offset, length) {
    if (length <= 0) return new Uint8Array(0);
    /** @type {SyncAccessHandleLike | null} */
    let handle = null;
    try {
      const dir = await this.getJobDir(jobId, false);
      const fh = await dir.getFileHandle(fileName, { create: false });
      handle = await fh.createSyncAccessHandle();
      const total = handle.getSize();
      if (offset >= total) return new Uint8Array(0);
      const readable = Math.min(length, total - offset);
      const out = new Uint8Array(readable);
      let pos = 0;
      while (pos < readable) {
        const view = pos === 0 ? out : out.subarray(pos);
        const n = handle.read(view, { at: offset + pos });
        if (n <= 0) break;
        pos += n;
      }
      return pos === readable ? out : out.subarray(0, pos);
    } catch (err) {
      throw classifyStorageError(err, `OPFS readSegmentSlice failed (${jobId}/${fileName} @ ${offset})`);
    } finally {
      if (handle) {
        try {
          handle.close();
        } catch {
          // ignore
        }
      }
    }
  }

  /**
   * Open a standalone FileSystemSyncAccessHandle for a named output file (e.g. `assembled.out`)
   * inside the job staging directory. Caller is responsible for flushing and closing it.
   * @param {string} jobId
   * @param {string} fileName
   * @param {{ truncateZero?: boolean }} [opts]
   * @returns {Promise<SyncAccessHandleLike>}
   */
  async openNamedSyncHandle(jobId, fileName, opts = {}) {
    try {
      const dir = await this.getJobDir(jobId, true);
      const fh = await dir.getFileHandle(fileName, { create: true });
      const handle = await fh.createSyncAccessHandle();
      if (opts.truncateZero) {
        handle.truncate(0);
        handle.flush();
      }
      return handle;
    } catch (err) {
      throw classifyStorageError(err, `OPFS openNamedSyncHandle failed (${jobId}/${fileName})`);
    }
  }

  /**
   * Inspect all files currently staged for a job (used for journal rebuild when IDB is unreadable).
   * @param {string} jobId
   * @returns {Promise<Array<{ name: string, size: number }>>}
   */
  async inspectJobFiles(jobId) {
    /** @type {Array<{ name: string, size: number }>} */
    const files = [];
    let dir;
    try {
      dir = await this.getJobDir(jobId, false);
    } catch {
      return files;
    }

    for await (const [name, entry] of dir.entries()) {
      if (entry.kind !== 'file') continue;
      let size = 0;
      // If range payload handle is currently open in this worker, read size from it directly
      if (name === RANGE_PAYLOAD_FILENAME && this._openRangeHandles.has(jobId)) {
        const openH = this._openRangeHandles.get(jobId);
        size = openH ? openH.getSize() : 0;
      } else {
        try {
          const f = await entry.getFile();
          size = f.size;
        } catch {
          // Fallback to SyncAccessHandle if getFile is unavailable
          try {
            const h = await entry.createSyncAccessHandle();
            size = h.getSize();
            h.close();
          } catch {
            size = 0;
          }
        }
      }
      files.push({ name, size });
    }
    files.sort((a, b) => a.name.localeCompare(b.name));
    return files;
  }

  /**
   * Obtain a disk-backed `File` reference for a staged file (streams from OPFS on Blob URL handoff,
   * zero RAM copy). Closes any open SyncAccessHandle on `payload.bin` first so browsers allow `getFile()`.
   * @param {string} jobId
   * @param {string} [fileName]
   * @returns {Promise<File>}
   */
  async getStagedFile(jobId, fileName = RANGE_PAYLOAD_FILENAME) {
    if (fileName === RANGE_PAYLOAD_FILENAME) {
      this.closeRangeHandle(jobId);
    }
    try {
      const dir = await this.getJobDir(jobId, false);
      const fh = await dir.getFileHandle(fileName, { create: false });
      return await fh.getFile();
    } catch (err) {
      throw classifyStorageError(err, `OPFS getStagedFile failed (${jobId}/${fileName})`);
    }
  }

  /**
   * Delete all OPFS staging data for a job (only called after final output is verified or job cancelled).
   * @param {string} jobId
   * @returns {Promise<void>}
   */
  async removeJobDir(jobId) {
    this.closeRangeHandle(jobId);
    try {
      const staging = await this._getStagingRoot(false);
      await staging.removeEntry(safeJobDirName(jobId), { recursive: true });
    } catch {
      // Directory already removed or never created
    }
  }

  /**
   * List all staged job directory names currently present in OPFS.
   * @returns {Promise<string[]>}
   */
  async listStagedJobIds() {
    /** @type {string[]} */
    const ids = [];
    let staging;
    try {
      staging = await this._getStagingRoot(false);
    } catch {
      return ids;
    }
    for await (const [name, entry] of staging.entries()) {
      if (entry.kind === 'directory') ids.push(name);
    }
    return ids.sort();
  }

  /**
   * Close all currently open range SyncAccessHandles.
   */
  closeAll() {
    for (const jobId of [...this._openRangeHandles.keys()]) {
      this.closeRangeHandle(jobId);
    }
  }
}
