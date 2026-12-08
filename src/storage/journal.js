// @ts-check
// Versioned IndexedDB Journal with strict durability and rolling backup copy.
//
// Stores:
// - `jobs`        (primary journal record per job, integrity-checked with `recordCrc32`)
// - `jobs_backup` (rolling second copy updated after every primary commit so a crash mid-write
//                  or corrupted primary record degrades cleanly to the previous intact copy)

import { classifyStorageError, DloaderError, ERROR_CODES } from '../shared/errors.js';
import { crc32String } from './crc32.js';

export const JOURNAL_DB_NAME = 'dloader_journal';
export const JOURNAL_SCHEMA_VERSION = 1;
export const STORE_JOBS = 'jobs';
export const STORE_JOBS_BACKUP = 'jobs_backup';

/**
 * @typedef {'pending' | 'downloading' | 'done' | 'unverified' | 'failed'} ChunkState
 */

/**
 * @typedef {'queued' | 'downloading' | 'paused' | 'waiting_network' | 'needs_refresh' | 'verifying' | 'assembling' | 'handoff' | 'done' | 'failed'} JobState
 */

/**
 * @typedef {Object} ChunkRecord
 * @property {number} index
 * @property {number} offset
 * @property {number} length
 * @property {ChunkState} state
 * @property {number} attempts
 * @property {number | null} crc32
 * @property {string} [filename]
 * @property {number} updatedAt
 */

/**
 * @typedef {Object} SourceDescriptor
 * @property {string} url
 * @property {string} [pageUrl]
 * @property {string} [extractor]
 * @property {Record<string, any>} [params]
 * @property {Record<string, string>} [headers]
 * @property {Record<string, any>} [format]
 */

/**
 * @typedef {Object} ValidatorSet
 * @property {number | null} contentLength
 * @property {string} etag
 * @property {string} lastModified
 * @property {string} [digest]
 */

/**
 * @typedef {Object} JournalJobRecord
 * @property {string} id
 * @property {number} schemaVersion
 * @property {'range' | 'segments'} layout
 * @property {SourceDescriptor} source
 * @property {number | null} totalSize
 * @property {boolean} resumable
 * @property {ValidatorSet} validators
 * @property {ChunkRecord[]} chunks
 * @property {JobState} state
 * @property {string} errorCode
 * @property {string} errorMessage
 * @property {string} filename
 * @property {string} title
 * @property {string} host
 * @property {string} ext
 * @property {string} protocol
 * @property {number} speedLimitBps
 * @property {number} connections
 * @property {number} createdAt
 * @property {number} updatedAt
 * @property {number | null} completedAt
 * @property {number} seq
 * @property {number} [recordCrc32]
 */

/**
 * Compute deterministic CRC32 over a journal record (excluding `recordCrc32` itself).
 * @param {JournalJobRecord} record
 * @returns {number}
 */
export function computeRecordCrc32(record) {
  const { recordCrc32: _omit, ...body } = record;
  return crc32String(JSON.stringify(body));
}

/**
 * Verify a journal record's schema and internal `recordCrc32` integrity checksum.
 * @param {any} raw
 * @returns {raw is JournalJobRecord}
 */
export function isValidJournalRecord(raw) {
  if (!raw || typeof raw !== 'object') return false;
  if (typeof raw.id !== 'string' || !raw.id) return false;
  if (raw.layout !== 'range' && raw.layout !== 'segments') return false;
  if (!Array.isArray(raw.chunks)) return false;
  if (typeof raw.recordCrc32 !== 'number') return false;
  try {
    return computeRecordCrc32(raw) === raw.recordCrc32;
  } catch {
    return false;
  }
}

/**
 * Wrap an IDBRequest in a Promise.
 * @template T
 * @param {IDBRequest<T>} req
 * @returns {Promise<T>}
 */
function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

/**
 * Wait for an IDBTransaction to complete or abort/error.
 * @param {IDBTransaction} tx
 * @returns {Promise<void>}
 */
function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction error'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Open a readwrite transaction with `durability: 'strict'` when supported by the runtime.
 * @param {IDBDatabase} db
 * @param {string | string[]} storeNames
 * @param {'readonly' | 'readwrite'} mode
 * @param {'strict' | 'relaxed' | 'default'} [durability]
 * @returns {IDBTransaction}
 */
function openTx(db, storeNames, mode, durability = 'strict') {
  if (mode === 'readwrite') {
    try {
      return db.transaction(storeNames, mode, { durability });
    } catch {
      return db.transaction(storeNames, mode);
    }
  }
  return db.transaction(storeNames, mode);
}

export class JournalStore {
  /**
   * @param {{
   *   idbFactory?: IDBFactory,
   *   dbName?: string,
   *   onBeforePrimaryWrite?: (rec: JournalJobRecord) => void | Promise<void>,
   *   onBeforeBackupWrite?: (rec: JournalJobRecord) => void | Promise<void>
   * }} [opts]
   */
  constructor(opts = {}) {
    /** @type {IDBFactory} */
    this._idb = opts.idbFactory || globalThis.indexedDB;
    this._dbName = opts.dbName || JOURNAL_DB_NAME;
    this._onBeforePrimaryWrite = opts.onBeforePrimaryWrite || null;
    this._onBeforeBackupWrite = opts.onBeforeBackupWrite || null;
    /** @type {Promise<IDBDatabase> | null} */
    this._dbPromise = null;
    /** @type {Map<string, Promise<unknown>>} */
    this._jobLocks = new Map();
  }

  /**
   * Serialize journal mutations per job ID.
   * @template T
   * @param {string} jobId
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  _withLock(jobId, fn) {
    const prev = this._jobLocks.get(jobId) || Promise.resolve();
    /** @type {Promise<T>} */
    const next = prev.then(() => fn(), () => fn());
    const tail = next.then(
      () => {
        if (this._jobLocks.get(jobId) === tail) this._jobLocks.delete(jobId);
      },
      () => {
        if (this._jobLocks.get(jobId) === tail) this._jobLocks.delete(jobId);
      }
    );
    this._jobLocks.set(jobId, tail);
    return next;
  }

  /**
   * Open (or return cached) IndexedDB database with versioned schema.
   * @returns {Promise<IDBDatabase>}
   */
  async open() {
    if (this._dbPromise) return this._dbPromise;
    if (!this._idb) {
      throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, 'IndexedDB is unavailable in this environment');
    }

    this._dbPromise = new Promise((resolve, reject) => {
      const req = this._idb.open(this._dbName, JOURNAL_SCHEMA_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_JOBS)) {
          db.createObjectStore(STORE_JOBS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_JOBS_BACKUP)) {
          db.createObjectStore(STORE_JOBS_BACKUP, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        this._dbPromise = null;
        reject(classifyStorageError(req.error, 'Failed to open IndexedDB journal'));
      };
    });

    return this._dbPromise;
  }

  /**
   * Close the database connection cleanly.
   */
  async close() {
    if (!this._dbPromise) return;
    try {
      const db = await this._dbPromise;
      db.close();
    } catch {
      // ignore
    } finally {
      this._dbPromise = null;
    }
  }

  /**
   * Write a complete job record with `recordCrc32` to primary `jobs` (`durability: 'strict'`),
   * then update the rolling backup copy in `jobs_backup` (`durability: 'strict'`).
   * @param {JournalJobRecord} record
   * @returns {Promise<JournalJobRecord>}
   */
  async putJob(record) {
    return this._withLock(record.id, async () => {
      const db = await this.open();
      /** @type {JournalJobRecord} */
      const stamped = {
        ...record,
        schemaVersion: JOURNAL_SCHEMA_VERSION,
        seq: (record.seq || 0) + 1,
        updatedAt: Date.now()
      };
      stamped.recordCrc32 = computeRecordCrc32(stamped);

      if (this._onBeforePrimaryWrite) {
        await this._onBeforePrimaryWrite(stamped);
      }

      try {
        const tx1 = openTx(db, STORE_JOBS, 'readwrite', 'strict');
        tx1.objectStore(STORE_JOBS).put(stamped);
        await txDone(tx1);
      } catch (err) {
        throw classifyStorageError(err, `Journal primary commit failed (${record.id})`);
      }

      // Rolling backup copy: separate strict transaction so a crash during one write
      // never destroys both copies simultaneously.
      try {
        if (this._onBeforeBackupWrite) {
          await this._onBeforeBackupWrite(stamped);
        }
        const tx2 = openTx(db, STORE_JOBS_BACKUP, 'readwrite', 'strict');
        tx2.objectStore(STORE_JOBS_BACKUP).put(stamped);
        await txDone(tx2);
      } catch {
        // Primary copy is already durably committed; backup lag is non-fatal
      }

      return stamped;
    });
  }

  /**
   * Read a job from primary `jobs`, falling back to rolling `jobs_backup` if primary is missing or corrupt.
   * Returns `{ record, source: 'primary' | 'backup' | 'none', primaryCorrupt, backupCorrupt }`.
   * @param {string} jobId
   * @returns {Promise<{ record: JournalJobRecord | null, source: 'primary' | 'backup' | 'none', primaryCorrupt: boolean, backupCorrupt: boolean }>}
   */
  async readJobWithIntegrity(jobId) {
    const db = await this.open();
    let primaryRaw = null;
    let backupRaw = null;
    let primaryReadErr = false;
    let backupReadErr = false;

    try {
      const tx = openTx(db, [STORE_JOBS, STORE_JOBS_BACKUP], 'readonly');
      [primaryRaw, backupRaw] = await Promise.all([
        reqToPromise(tx.objectStore(STORE_JOBS).get(jobId)),
        reqToPromise(tx.objectStore(STORE_JOBS_BACKUP).get(jobId))
      ]);
    } catch {
      primaryReadErr = true;
      backupReadErr = true;
    }

    const primaryValid = !primaryReadErr && isValidJournalRecord(primaryRaw);
    const backupValid = !backupReadErr && isValidJournalRecord(backupRaw);
    const primaryCorrupt = primaryReadErr || (primaryRaw != null && !primaryValid);
    const backupCorrupt = backupReadErr || (backupRaw != null && !backupValid);

    if (primaryValid) {
      return { record: primaryRaw, source: 'primary', primaryCorrupt: false, backupCorrupt };
    }
    if (backupValid) {
      return { record: backupRaw, source: 'backup', primaryCorrupt, backupCorrupt: false };
    }
    return { record: null, source: 'none', primaryCorrupt, backupCorrupt };
  }

  /**
   * List all job IDs known to either primary or backup stores.
   * @returns {Promise<string[]>}
   */
  async listJobIds() {
    const db = await this.open();
    const tx = openTx(db, [STORE_JOBS, STORE_JOBS_BACKUP], 'readonly');
    const [k1, k2] = await Promise.all([
      reqToPromise(tx.objectStore(STORE_JOBS).getAllKeys()),
      reqToPromise(tx.objectStore(STORE_JOBS_BACKUP).getAllKeys())
    ]);
    const all = new Set([...k1.map(String), ...k2.map(String)]);
    return Array.from(all);
  }

  /**
   * Mutate a job record atomically under its per-job lock (excluding chunk `done` transitions,
   * which MUST only go through `commitChunkRecord` from `DurableJobStore`).
   * @param {string} jobId
   * @param {(current: JournalJobRecord) => JournalJobRecord} updater
   * @returns {Promise<JournalJobRecord>}
   */
  async mutateJob(jobId, updater) {
    return this._withLock(jobId, async () => {
      const { record } = await this.readJobWithIntegrity(jobId);
      if (!record) {
        throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, `Journal record missing or corrupt for job ${jobId}`);
      }
      const next = updater(structuredClone(record));
      const db = await this.open();
      /** @type {JournalJobRecord} */
      const stamped = {
        ...next,
        id: record.id,
        schemaVersion: JOURNAL_SCHEMA_VERSION,
        seq: (record.seq || 0) + 1,
        updatedAt: Date.now()
      };
      stamped.recordCrc32 = computeRecordCrc32(stamped);

      if (this._onBeforePrimaryWrite) {
        await this._onBeforePrimaryWrite(stamped);
      }

      try {
        const tx1 = openTx(db, STORE_JOBS, 'readwrite', 'strict');
        tx1.objectStore(STORE_JOBS).put(stamped);
        await txDone(tx1);
      } catch (err) {
        throw classifyStorageError(err, `Journal commit failed (${jobId})`);
      }

      try {
        if (this._onBeforeBackupWrite) {
          await this._onBeforeBackupWrite(stamped);
        }
        const tx2 = openTx(db, STORE_JOBS_BACKUP, 'readwrite', 'strict');
        tx2.objectStore(STORE_JOBS_BACKUP).put(stamped);
        await txDone(tx2);
      } catch {
        // non-fatal; primary committed
      }

      return stamped;
    });
  }

  /**
   * Delete a job from both primary and backup stores.
   * @param {string} jobId
   * @returns {Promise<void>}
   */
  async deleteJob(jobId) {
    await this._withLock(jobId, async () => {
      const db = await this.open();
      const tx = openTx(db, [STORE_JOBS, STORE_JOBS_BACKUP], 'readwrite', 'strict');
      tx.objectStore(STORE_JOBS).delete(jobId);
      tx.objectStore(STORE_JOBS_BACKUP).delete(jobId);
      await txDone(tx);
    });
  }
}
