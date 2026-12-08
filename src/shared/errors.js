// @ts-check
// Canonical typed error codes and DloaderError class.
// No generic "failed" errors: every failure carries a specific, inspectable ErrorCode.

/**
 * @typedef {'network_offline'
 *   | 'server_no_range'
 *   | 'url_expired'
 *   | 'validator_changed'
 *   | 'disk_full'
 *   | 'quota_exceeded'
 *   | 'drm_protected'
 *   | 'extractor_failed'
 *   | 'final_file_missing'
 *   | 'handoff_failed'
 *   | 'storage_corrupt'
 *   | 'http_error'
 *   | 'stalled'
 *   | 'cancelled'} ErrorCode
 */

export const ERROR_CODES = Object.freeze({
  NETWORK_OFFLINE: /** @type {ErrorCode} */ ('network_offline'),
  SERVER_NO_RANGE: /** @type {ErrorCode} */ ('server_no_range'),
  URL_EXPIRED: /** @type {ErrorCode} */ ('url_expired'),
  VALIDATOR_CHANGED: /** @type {ErrorCode} */ ('validator_changed'),
  DISK_FULL: /** @type {ErrorCode} */ ('disk_full'),
  QUOTA_EXCEEDED: /** @type {ErrorCode} */ ('quota_exceeded'),
  DRM_PROTECTED: /** @type {ErrorCode} */ ('drm_protected'),
  EXTRACTOR_FAILED: /** @type {ErrorCode} */ ('extractor_failed'),
  FINAL_FILE_MISSING: /** @type {ErrorCode} */ ('final_file_missing'),
  HANDOFF_FAILED: /** @type {ErrorCode} */ ('handoff_failed'),
  STORAGE_CORRUPT: /** @type {ErrorCode} */ ('storage_corrupt'),
  HTTP_ERROR: /** @type {ErrorCode} */ ('http_error'),
  STALLED: /** @type {ErrorCode} */ ('stalled'),
  CANCELLED: /** @type {ErrorCode} */ ('cancelled')
});

export class DloaderError extends Error {
  /**
   * @param {ErrorCode} code
   * @param {string} message
   * @param {{ cause?: unknown, details?: Record<string, any> }} [opts]
   */
  constructor(code, message, opts = {}) {
    super(message);
    this.name = 'DloaderError';
    /** @type {ErrorCode} */
    this.code = code;
    /** @type {Record<string, any> | undefined} */
    this.details = opts.details;
    if (opts.cause !== undefined) {
      this.cause = opts.cause;
    }
  }
}

/**
 * Classify a raw storage/OPFS/IDB exception into a typed DloaderError.
 * @param {unknown} err
 * @param {string} [context]
 * @returns {DloaderError}
 */
export function classifyStorageError(err, context = 'Storage operation failed') {
  if (err instanceof DloaderError) return err;
  const name = /** @type {any} */ (err)?.name || '';
  const msg = /** @type {any} */ (err)?.message || String(err || '');
  const low = `${name} ${msg}`.toLowerCase();

  if (low.includes('enospc') || low.includes('no space left') || low.includes('disk full')) {
    return new DloaderError(ERROR_CODES.DISK_FULL, `${context}: disk full (${msg})`, { cause: err });
  }
  if (name === 'QuotaExceededError' || low.includes('quota')) {
    return new DloaderError(ERROR_CODES.QUOTA_EXCEEDED, `${context}: browser storage quota exceeded (${msg})`, { cause: err });
  }
  return new DloaderError(ERROR_CODES.STORAGE_CORRUPT, `${context}: ${msg}`, { cause: err });
}
