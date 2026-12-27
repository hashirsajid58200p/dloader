// @ts-check
// Race-free storage layer:
// - One key per job (`job_<id>`) + separate ordered index (`job_index`) in chrome.storage.local
// - Promise-based single-writer mutex per lock scope to prevent read-modify-write races
// - Persisted notification metadata & tab extraction state so Service Worker death never loses state

import { LIMITS, STORAGE_KEYS } from './constants.js';
import { DEFAULT_SETTINGS, createId } from './schema.js';

/**
 * @typedef {Object} DownloadJobRecord
 * @property {string} id
 * @property {string} title
 * @property {string} filename
 * @property {string} quality
 * @property {string} ext
 * @property {string} [thumbnail]
 * @property {string} host
 * @property {string} sourceUrl
 * @property {string} protocol
 * @property {'native' | 'browser'} engine
 * @property {string} status
 * @property {string} [state]
 * @property {boolean} [resumable]
 * @property {boolean} [stagedHandoff]
 * @property {number | null} [expectedSize]
 * @property {string} [restartReason]
 * @property {number} progress
 * @property {number} speedBps
 * @property {number} eta
 * @property {number} downloadedBytes
 * @property {number} totalBytes
 * @property {number} segmentsDone
 * @property {number} segmentsTotal
 * @property {string} [chunkMap]
 * @property {number} [connections]
 * @property {number} [speedLimitBps]
 * @property {Array<{ t: number, bps: number }>} [speedHistory]
 * @property {number | null} downloadId
 * @property {string} filePath
 * @property {string} error
 * @property {string} [errorCode]
 * @property {boolean} [recovered]
 * @property {boolean} [restartRequired]
 * @property {boolean} [incognito]
 * @property {Record<string, string>} [headers]
 * @property {any} [format]
 * @property {any} [media]
 * @property {import('./source-descriptor.js').SourceDescriptor} [sourceDescriptor]
 * @property {{ contentLength?: number | null, etag?: string, lastModified?: string }} [validators]
 * @property {number} createdAt
 * @property {number} [updatedAt]
 * @property {number} [lastSampleBytes]
 * @property {number} [lastSampleAt]
 * @property {number} [lastActivityAt]
 */

/**
 * @typedef {Object} HistoryEntryRecord
 * @property {string} id
 * @property {number | null} downloadId
 * @property {string} filePath
 * @property {string} filename
 * @property {string} title
 * @property {string} quality
 * @property {string} ext
 * @property {number} sizeBytes
 * @property {string} [thumbnail]
 * @property {string} host
 * @property {string} sourceUrl
 * @property {string} engine
 * @property {number} completedAt
 */

/**
 * @typedef {Object} NotificationMeta
 * @property {string} [filePath]
 * @property {number | null} [downloadId]
 * @property {number} createdAt
 */

/** @type {Map<string, Promise<unknown>>} */
const lockChains = new Map();

/**
 * Execute `fn` exclusively under a named single-writer promise queue.
 * Guarantees read-modify-write sequences on the same lock scope never interleave.
 * @template T
 * @param {string} scope
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export function withStorageLock(scope, fn) {
  const prev = lockChains.get(scope) || Promise.resolve();
  /** @type {Promise<T>} */
  const next = prev.then(() => fn(), () => fn());
  const tail = next.then(
    () => {
      if (lockChains.get(scope) === tail) lockChains.delete(scope);
    },
    () => {
      if (lockChains.get(scope) === tail) lockChains.delete(scope);
    }
  );
  lockChains.set(scope, tail);
  return next;
}

/**
 * @param {string} jobId
 * @returns {string}
 */
export function jobStorageKey(jobId) {
  return `${STORAGE_KEYS.JOB_PREFIX}${jobId}`;
}

/**
 * Get the ordered array of job IDs from chrome.storage.local.
 * @returns {Promise<string[]>}
 */
export async function getJobIndex() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.JOB_INDEX);
  const raw = res[STORAGE_KEYS.JOB_INDEX];
  return Array.isArray(raw) ? raw.filter((x) => typeof x === 'string') : [];
}

/**
 * Read a single job record by ID.
 * @param {string} jobId
 * @returns {Promise<DownloadJobRecord | null>}
 */
export async function getJob(jobId) {
  if (!jobId) return null;
  const key = jobStorageKey(jobId);
  const res = await chrome.storage.local.get(key);
  return /** @type {DownloadJobRecord | null} */ (res[key] || null);
}

/**
 * Read all jobs in index order.
 * @returns {Promise<DownloadJobRecord[]>}
 */
export async function listJobs() {
  const ids = await getJobIndex();
  if (ids.length === 0) return [];
  const keys = ids.map(jobStorageKey);
  const res = await chrome.storage.local.get(keys);
  /** @type {DownloadJobRecord[]} */
  const jobs = [];
  for (const id of ids) {
    const rec = res[jobStorageKey(id)];
    if (rec && typeof rec === 'object') {
      jobs.push(/** @type {DownloadJobRecord} */ (rec));
    }
  }
  return jobs;
}

/**
 * Insert or prepend a job into its own key (`job_<id>`) and update `job_index` atomically under lock.
 * Enforces `LIMITS.MAX_JOBS` by evicting oldest completed/errored jobs first.
 * @param {DownloadJobRecord} job
 * @returns {Promise<DownloadJobRecord>}
 */
export async function putJob(job) {
  return withStorageLock('jobs_index', async () => {
    const ids = await getJobIndex();
    const filtered = ids.filter((id) => id !== job.id);
    const nextIds = [job.id, ...filtered];
    /** @type {string[]} */
    const keysToRemove = [];

    if (nextIds.length > LIMITS.MAX_JOBS) {
      const overflow = nextIds.splice(LIMITS.MAX_JOBS);
      for (const oldId of overflow) {
        keysToRemove.push(jobStorageKey(oldId));
      }
    }

    const record = { ...job, updatedAt: Date.now() };
    await chrome.storage.local.set({
      [jobStorageKey(job.id)]: record,
      [STORAGE_KEYS.JOB_INDEX]: nextIds
    });
    if (keysToRemove.length > 0) {
      await chrome.storage.local.remove(keysToRemove);
    }
    return record;
  });
}

/**
 * Patch a single job record under a per-job write lock (never touches unrelated jobs).
 * @param {string} jobId
 * @param {Partial<DownloadJobRecord>} patch
 * @returns {Promise<DownloadJobRecord | null>}
 */
export async function updateJobRecord(jobId, patch) {
  if (!jobId) return null;
  return withStorageLock(`job:${jobId}`, async () => {
    const existing = await getJob(jobId);
    if (!existing) return null;
    const updated = { ...existing, ...patch, updatedAt: Date.now() };
    await chrome.storage.local.set({ [jobStorageKey(jobId)]: updated });
    return updated;
  });
}

/**
 * Delete a job record and remove its ID from `job_index`.
 * @param {string} jobId
 * @returns {Promise<void>}
 */
export async function deleteJob(jobId) {
  if (!jobId) return;
  await withStorageLock('jobs_index', async () => {
    await withStorageLock(`job:${jobId}`, async () => {
      const ids = await getJobIndex();
      const nextIds = ids.filter((id) => id !== jobId);
      await chrome.storage.local.set({ [STORAGE_KEYS.JOB_INDEX]: nextIds });
      await chrome.storage.local.remove(jobStorageKey(jobId));
    });
  });
}

/**
 * Find a job matching a browser `chrome.downloads` ID.
 * @param {number} downloadId
 * @returns {Promise<DownloadJobRecord | null>}
 */
export async function findJobByDownloadId(downloadId) {
  const jobs = await listJobs();
  return jobs.find((j) => j.downloadId === downloadId) || null;
}

/**
 * Remove all `completed` and `error` jobs from storage, returning the removed job records.
 * @returns {Promise<DownloadJobRecord[]>}
 */
export async function clearFinishedJobs() {
  return withStorageLock('jobs_index', async () => {
    const jobs = await listJobs();
    /** @type {DownloadJobRecord[]} */
    const removed = [];
    /** @type {string[]} */
    const keptIds = [];
    /** @type {string[]} */
    const removeKeys = [];

    for (const j of jobs) {
      if (j.status === 'completed' || j.status === 'error') {
        removed.push(j);
        removeKeys.push(jobStorageKey(j.id));
      } else {
        keptIds.push(j.id);
      }
    }

    await chrome.storage.local.set({ [STORAGE_KEYS.JOB_INDEX]: keptIds });
    if (removeKeys.length > 0) {
      await chrome.storage.local.remove(removeKeys);
    }
    return removed;
  });
}

/**
 * Check if a `chrome.storage.onChanged` diff touches any job record or the job index.
 * @param {Record<string, chrome.storage.StorageChange>} changes
 * @param {string} area
 * @returns {boolean}
 */
export function isJobStorageChange(changes, area) {
  if (area !== 'local' || !changes) return false;
  if (STORAGE_KEYS.JOB_INDEX in changes) return true;
  return Object.keys(changes).some((k) => k.startsWith(STORAGE_KEYS.JOB_PREFIX));
}

// ----- Settings & History (serialized under mutex) -----

/**
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
export async function getSettings() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  return { ...DEFAULT_SETTINGS, ...(res[STORAGE_KEYS.SETTINGS] || {}) };
}

/**
 * @param {Partial<typeof DEFAULT_SETTINGS>} patch
 * @returns {Promise<typeof DEFAULT_SETTINGS>}
 */
export async function saveSettings(patch) {
  return withStorageLock('settings', async () => {
    const prev = await getSettings();
    const next = { ...prev, ...(patch || {}) };
    await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: next });
    return next;
  });
}

/**
 * @returns {Promise<HistoryEntryRecord[]>}
 */
export async function getHistory() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.HISTORY);
  const raw = res[STORAGE_KEYS.HISTORY];
  return Array.isArray(raw) ? raw : [];
}

/**
 * @param {Partial<HistoryEntryRecord> & { filename: string, title?: string }} entry
 * @returns {Promise<HistoryEntryRecord>}
 */
export async function addHistoryEntry(entry) {
  return withStorageLock('history', async () => {
    const history = await getHistory();
    /** @type {HistoryEntryRecord} */
    const item = {
      id: entry.id || createId('hist'),
      downloadId: entry.downloadId ?? null,
      filePath: entry.filePath || '',
      filename: entry.filename,
      title: entry.title || entry.filename,
      quality: entry.quality || '',
      ext: entry.ext || 'mp4',
      sizeBytes: entry.sizeBytes || 0,
      host: entry.host || '',
      thumbnail: entry.thumbnail || /** @type {any} */ (entry).media?.thumbnail || '',
      sourceUrl: entry.sourceUrl || '',
      engine: entry.engine || 'browser',
      completedAt: Date.now()
    };
    history.unshift(item);
    if (history.length > LIMITS.MAX_HISTORY) history.length = LIMITS.MAX_HISTORY;
    await chrome.storage.local.set({ [STORAGE_KEYS.HISTORY]: history });
    return item;
  });
}

/**
 * @returns {Promise<void>}
 */
export async function clearHistory() {
  await withStorageLock('history', async () => {
    await chrome.storage.local.set({ [STORAGE_KEYS.HISTORY]: [] });
  });
}

// ----- Notification metadata persistence (survives SW sleep) -----

/**
 * @param {string} notifId
 * @param {{ filePath?: string, downloadId?: number | null }} meta
 * @returns {Promise<void>}
 */
export async function saveNotificationMeta(notifId, meta) {
  await withStorageLock('notif_meta', async () => {
    const res = await chrome.storage.session.get(STORAGE_KEYS.NOTIF_META_MAP);
    /** @type {Record<string, NotificationMeta>} */
    const map = { ...(res[STORAGE_KEYS.NOTIF_META_MAP] || {}) };
    map[notifId] = { ...meta, createdAt: Date.now() };
    const entries = Object.entries(map);
    if (entries.length > LIMITS.MAX_NOTIF_META) {
      entries.sort((a, b) => (b[1].createdAt || 0) - (a[1].createdAt || 0));
      const trimmed = Object.fromEntries(entries.slice(0, LIMITS.MAX_NOTIF_META));
      await chrome.storage.session.set({ [STORAGE_KEYS.NOTIF_META_MAP]: trimmed });
      return;
    }
    await chrome.storage.session.set({ [STORAGE_KEYS.NOTIF_META_MAP]: map });
  });
}

/**
 * Read and delete stored notification metadata for a clicked notification.
 * @param {string} notifId
 * @returns {Promise<NotificationMeta | null>}
 */
export async function consumeNotificationMeta(notifId) {
  return withStorageLock('notif_meta', async () => {
    const res = await chrome.storage.session.get(STORAGE_KEYS.NOTIF_META_MAP);
    /** @type {Record<string, NotificationMeta>} */
    const map = { ...(res[STORAGE_KEYS.NOTIF_META_MAP] || {}) };
    const hit = map[notifId] || null;
    if (hit) {
      delete map[notifId];
      await chrome.storage.session.set({ [STORAGE_KEYS.NOTIF_META_MAP]: map });
    }
    return hit;
  });
}
