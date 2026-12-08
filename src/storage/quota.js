// @ts-check
// Persistent storage request (`navigator.storage.persist()`) and pre-flight quota checks (`estimate()`).

import { DloaderError, ERROR_CODES } from '../shared/errors.js';

/**
 * @typedef {Object} StorageManagerLike
 * @property {() => Promise<boolean>} [persist]
 * @property {() => Promise<boolean>} [persisted]
 * @property {() => Promise<{ usage?: number, quota?: number }>} [estimate]
 */

/**
 * @typedef {Object} QuotaCheckResult
 * @property {boolean} ok
 * @property {number} usageBytes
 * @property {number} quotaBytes
 * @property {number} availableBytes
 * @property {number} requiredBytes
 */

const SAFETY_MARGIN_BYTES = 16 * 1024 * 1024; // Keep 16 MB headroom for journal + metadata

/**
 * Request persistent browser storage so the browser will not silently evict OPFS/IndexedDB staging data.
 * Safe to call repeatedly; returns `{ supported, persisted }`.
 * @param {StorageManagerLike | null} [storageMgr]
 * @returns {Promise<{ supported: boolean, persisted: boolean }>}
 */
export async function ensurePersistentStorage(storageMgr = getDefaultStorageManager()) {
  if (!storageMgr) return { supported: false, persisted: false };
  try {
    if (typeof storageMgr.persisted === 'function') {
      const already = await storageMgr.persisted();
      if (already) return { supported: true, persisted: true };
    }
    if (typeof storageMgr.persist === 'function') {
      const granted = await storageMgr.persist();
      return { supported: true, persisted: Boolean(granted) };
    }
    return { supported: false, persisted: false };
  } catch {
    return { supported: true, persisted: false };
  }
}

/**
 * Check available storage quota via `navigator.storage.estimate()` before starting or preallocating a job.
 * Throws a typed `DloaderError` (`quota_exceeded` or `disk_full`) if insufficient space is available.
 * @param {number} requiredBytes
 * @param {{ storageMgr?: StorageManagerLike | null, marginBytes?: number }} [opts]
 * @returns {Promise<QuotaCheckResult>}
 */
export async function assertStorageSpace(requiredBytes, opts = {}) {
  const storageMgr = opts.storageMgr !== undefined ? opts.storageMgr : getDefaultStorageManager();
  const margin = opts.marginBytes ?? SAFETY_MARGIN_BYTES;
  const needed = Math.max(0, Number(requiredBytes) || 0);

  if (!storageMgr || typeof storageMgr.estimate !== 'function') {
    return {
      ok: true,
      usageBytes: 0,
      quotaBytes: 0,
      availableBytes: Number.MAX_SAFE_INTEGER,
      requiredBytes: needed
    };
  }

  const est = await storageMgr.estimate();
  const usageBytes = Math.max(0, Number(est?.usage) || 0);
  const quotaBytes = Math.max(0, Number(est?.quota) || 0);

  // If browser reports quota === 0, treat as unavailable estimate rather than false positive
  if (quotaBytes === 0) {
    return {
      ok: true,
      usageBytes,
      quotaBytes: 0,
      availableBytes: Number.MAX_SAFE_INTEGER,
      requiredBytes: needed
    };
  }

  const availableBytes = Math.max(0, quotaBytes - usageBytes);
  if (needed > 0 && availableBytes < needed + margin) {
    const code = availableBytes < 32 * 1024 * 1024 ? ERROR_CODES.DISK_FULL : ERROR_CODES.QUOTA_EXCEEDED;
    throw new DloaderError(
      code,
      `Insufficient storage space: need ${needed + margin} bytes, only ${availableBytes} bytes available (quota=${quotaBytes}, usage=${usageBytes})`,
      { details: { usageBytes, quotaBytes, availableBytes, requiredBytes: needed } }
    );
  }

  return {
    ok: true,
    usageBytes,
    quotaBytes,
    availableBytes,
    requiredBytes: needed
  };
}

/**
 * @returns {StorageManagerLike | null}
 */
function getDefaultStorageManager() {
  if (typeof navigator !== 'undefined' && navigator.storage) {
    return navigator.storage;
  }
  return null;
}
