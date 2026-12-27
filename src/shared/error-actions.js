// @ts-check
// Typed error → human reason + suggested action for popup/manager UI.
// The UI is a view of journal/job state; these strings never invent a second truth.

/**
 * @typedef {Object} ErrorAction
 * @property {string} title
 * @property {string} reason
 * @property {string} action
 * @property {'refresh' | 'resume' | 'retry' | 'restart' | 'open_settings' | 'none'} primary
 */

/** @type {Readonly<Record<string, ErrorAction>>} */
const TABLE = Object.freeze({
  network_offline: {
    title: 'Network offline',
    reason: 'No route to the media host. Finished chunks are kept on disk.',
    action: 'Reconnect, then Resume — download continues from the last durable chunk.',
    primary: 'resume'
  },
  url_expired: {
    title: 'URL expired',
    reason: 'The signed or session URL returned 403/410.',
    action: 'Open the video page to continue — Dloader will refresh the link and resume only if the file matches.',
    primary: 'refresh'
  },
  validator_changed: {
    title: 'Server file changed',
    reason: 'ETag or size no longer matches the file you started downloading.',
    action: 'Restart only if you accept re-fetching from zero — never done silently.',
    primary: 'restart'
  },
  server_no_range: {
    title: 'No Range support',
    reason: 'Server does not support resumable byte ranges.',
    action: 'Download continues as a single stream; pause may lose in-flight bytes.',
    primary: 'none'
  },
  disk_full: {
    title: 'Disk full',
    reason: 'Not enough free space for staging or the final file.',
    action: 'Free disk space, then Resume.',
    primary: 'resume'
  },
  quota_exceeded: {
    title: 'Storage quota exceeded',
    reason: 'Browser storage quota blocked a durable write.',
    action: 'Free browser storage or enable persistent storage, then Resume.',
    primary: 'resume'
  },
  drm_protected: {
    title: 'DRM protected',
    reason: 'Widevine / PlayReady / FairPlay / SAMPLE-AES / CENC detected.',
    action: 'This stream cannot be downloaded. Pick a clear (non-DRM) format.',
    primary: 'none'
  },
  extractor_failed: {
    title: 'Extraction failed',
    reason: 'Could not obtain a fresh playable URL from the page or extractor.',
    action: 'Open the video page to continue, then click Refresh URL or Retry.',
    primary: 'refresh'
  },
  final_file_missing: {
    title: 'Final file missing',
    reason: 'Download completed earlier, but the saved file was deleted.',
    action: 'Re-download if you still need the file. Staging may already be cleaned up.',
    primary: 'retry'
  },
  handoff_failed: {
    title: 'Handoff failed',
    reason: 'Browser download of the staged file failed or size mismatched.',
    action: 'Retry — staged OPFS data is preserved when possible.',
    primary: 'retry'
  },
  storage_corrupt: {
    title: 'Storage corrupt',
    reason: 'Journal or OPFS staging failed integrity checks.',
    action: 'Resume to re-verify; unverified chunks will be re-fetched.',
    primary: 'resume'
  },
  http_error: {
    title: 'HTTP error',
    reason: 'The media host returned an unexpected HTTP failure.',
    action: 'Resume to retry. If it keeps failing, Refresh URL.',
    primary: 'resume'
  },
  stalled: {
    title: 'Connection stalled',
    reason: 'No bytes received for several seconds; the chunk was aborted.',
    action: 'Resume — the stalled chunk will be retried.',
    primary: 'resume'
  },
  verification_failed: {
    title: 'Verification failed',
    reason: 'The assembled file failed media integrity, track, or duration verification and was not marked complete.',
    action: 'Retry the download or pick a different quality.',
    primary: 'retry'
  },
  cancelled: {
    title: 'Cancelled',
    reason: 'Download was cancelled by the user.',
    action: 'Start a new download if needed.',
    primary: 'none'
  }
});

/**
 * @param {string} [errorCode]
 * @param {string} [fallbackMessage]
 * @returns {ErrorAction}
 */
export function describeJobError(errorCode, fallbackMessage = '') {
  const key = String(errorCode || '').trim();
  if (key && TABLE[key]) return TABLE[key];
  return {
    title: 'Download failed',
    reason: fallbackMessage || 'An unexpected error stopped this download.',
    action: 'Resume or Retry. Check the typed error code in the job details if present.',
    primary: 'retry'
  };
}

/**
 * Short one-line label for compact UI (popup queue row).
 * @param {string} [errorCode]
 * @param {string} [fallbackMessage]
 * @returns {string}
 */
export function shortErrorLabel(errorCode, fallbackMessage = '') {
  const d = describeJobError(errorCode, fallbackMessage);
  if (errorCode && TABLE[errorCode]) return `${d.title} — ${d.action.split('—')[0].trim()}`;
  return fallbackMessage || d.title;
}

/**
 * Build a clean, copyable diagnostic text block for a failed/needs_refresh job.
 * Never includes request headers, cookies, or authorization tokens.
 * @param {any} job
 * @returns {string}
 */
export function formatErrorDetails(job) {
  if (!job || typeof job !== 'object') return 'Dloader Error Report\nNo job details available.';
  const d = describeJobError(job.errorCode, job.error || '');
  const lines = [
    'Dloader Error Details',
    `Time: ${new Date().toISOString()}`,
    `Job ID: ${job.id || 'unknown'}`,
    `Filename: ${job.filename || 'unknown'}`,
    `Host: ${job.host || 'unknown'}`,
    `Protocol: ${job.protocol || 'unknown'} (${job.engine || 'browser'})`,
    `State: ${job.state || job.status || 'unknown'}`,
    `Error Code: ${job.errorCode || 'none'}`,
    `Summary: ${d.title}`,
    `Message: ${job.error || d.reason}`,
    `Progress: ${Math.round(Number(job.progress) || 0)}% (${Number(job.downloadedBytes) || 0} / ${Number(job.totalBytes) || 0} bytes)`
  ];
  if ((Number(job.segmentsTotal) || 0) > 0) {
    lines.push(`Chunks: ${Number(job.segmentsDone) || 0}/${Number(job.segmentsTotal) || 0}`);
  }
  if ((Number(job.connections) || 0) > 0) {
    lines.push(`Connections: ${Number(job.connections)}`);
  }
  lines.push(`Suggested Action: ${d.action}`);
  return lines.join('\n');
}
