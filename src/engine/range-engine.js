// @ts-check
// Crash-only, disk-backed Range Chunk Download Engine for direct files.
//
// Guarantees:
// - Streams all data directly into OPFS via DurableJobStore (write -> flush -> CRC32 -> strict IDB journal).
// - Never holds a full file in RAM (at most `connections * chunkSize` in flight).
// - Uses `If-Range` with stored validators on every resume; detects and surfaces `validator_changed`.
// - Handles 200-instead-of-206, 416, 429/503 Retry-After, 403/410 url_expired, truncated bodies,
//   Content-Range mismatches, per-chunk stall watchdogs, and offline `waiting_network` same-host probing.
// - Verifies total size, streaming full-file CRC32, and optional server digests before handoff.
// - Never deletes OPFS staging until the browser confirms the final file on disk.

import { CLOCK_GAP_MS } from '../shared/constants.js';
import { DloaderError, ERROR_CODES } from '../shared/errors.js';
import { encodeChunkMap } from '../shared/speed-samples.js';
import { createSha256, createMd5, parseServerDigestHeader } from '../storage/digests.js';
import { createCrc32 } from '../storage/crc32.js';
import { buildRangeChunkTable, DurableJobStore } from '../storage/durable-store.js';
import { RANGE_PAYLOAD_FILENAME } from '../storage/opfs.js';
import { consumeDualLimits, SpeedMeter, TokenBucketLimiter } from './rate-limiter.js';
import { assertTransition, JOB_STATES, stateToLegacyStatus } from './state-machine.js';
import { assertMediaContentType, assertNotErrorPayloadBytes } from './media-guard.js';
import { verifyStagedMediaFile } from './verifier.js';

const KB = 1024;
const MB = 1024 * 1024;

/** @type {Record<string, { chunkSize: number, maxConnections: number }>} */
export const HOST_PROFILES = typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__
  ? {
      'fbcdn.net': { chunkSize: 1 * MB, maxConnections: 4 },
      'cdninstagram.com': { chunkSize: 1 * MB, maxConnections: 4 },
      'twimg.com': { chunkSize: 1 * MB, maxConnections: 4 }
    }
  : {
      'googlevideo.com': { chunkSize: 1 * MB, maxConnections: 4 },
      'fbcdn.net': { chunkSize: 1 * MB, maxConnections: 4 },
      'cdninstagram.com': { chunkSize: 1 * MB, maxConnections: 4 },
      'twimg.com': { chunkSize: 1 * MB, maxConnections: 4 }
    };

/**
 * Select fixed chunk size and max connection cap for a given host & file size.
 * Sized to commit verified parts frequently so mid-download crashes/pauses stay strictly
 * under 1.1x transfer overhead on range-capable servers.
 * @param {number} totalSize
 * @param {string} host
 * @param {number} [overrideChunkSize]
 * @returns {{ chunkSize: number, maxConnections: number }}
 */
export function resolveHostProfile(totalSize, host, overrideChunkSize = 0) {
  const cleanHost = (host || '').toLowerCase();
  let matched = null;
  for (const [domain, prof] of Object.entries(HOST_PROFILES)) {
    if (cleanHost === domain || cleanHost.endsWith(`.${domain}`)) {
      matched = prof;
      break;
    }
  }
  const baseMax = matched ? matched.maxConnections : 8;
  if (overrideChunkSize && overrideChunkSize >= 64 * KB) {
    return { chunkSize: overrideChunkSize, maxConnections: baseMax };
  }
  if (totalSize > 0 && totalSize <= 4 * MB) {
    return { chunkSize: 128 * KB, maxConnections: Math.min(baseMax, 2) };
  }
  if (totalSize > 4 * MB && totalSize <= 32 * MB) {
    return { chunkSize: 256 * KB, maxConnections: Math.min(baseMax, 3) };
  }
  if (totalSize > 32 * MB && totalSize <= 128 * MB) {
    return { chunkSize: 512 * KB, maxConnections: Math.min(baseMax, 4) };
  }
  const baseChunk = matched ? matched.chunkSize : 1 * MB;
  return { chunkSize: baseChunk, maxConnections: Math.min(baseMax, 4) };
}

/**
 * Parse `Content-Range: bytes start-end/total` (or `bytes *\/total`).
 * @param {string | null} header
 * @returns {{ start: number | null, end: number | null, total: number | null } | null}
 */
export function parseContentRange(header) {
  if (!header) return null;
  const m = /^bytes\s+(?:(\d+)-(\d+)|\*)\/(\d+|\*)$/i.exec(header.trim());
  if (!m) return null;
  return {
    start: m[1] !== undefined ? Number(m[1]) : null,
    end: m[2] !== undefined ? Number(m[2]) : null,
    total: m[3] !== '*' ? Number(m[3]) : null
  };
}

/**
 * Parse `Retry-After` header (integer seconds or HTTP-date) into milliseconds.
 * @param {string | null} header
 * @param {number} [fallbackMs]
 * @returns {number}
 */
export function parseRetryAfterMs(header, fallbackMs = 2000) {
  if (!header) return fallbackMs;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.max(200, Math.min(60000, Number(trimmed) * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(200, Math.min(60000, dateMs - Date.now()));
  }
  return fallbackMs;
}

/**
 * Abortable sleep helper.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(undefined);
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Detect whether a fetch error looks like a network/socket failure rather than an HTTP status error.
 * @param {unknown} err
 * @returns {boolean}
 */
function isNetworkFailure(err) {
  if (err instanceof DloaderError) {
    return err.code === ERROR_CODES.NETWORK_OFFLINE || err.code === ERROR_CODES.STALLED;
  }
  const name = /** @type {any} */ (err)?.name || '';
  const msg = String(/** @type {any} */ (err)?.message || err || '').toLowerCase();
  return (
    name === 'TypeError' ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network error') ||
    msg.includes('econnreset') ||
    msg.includes('socket') ||
    msg.includes('err_internet') ||
    msg.includes('err_connection') ||
    msg.includes('err_proxy')
  );
}

/**
 * @typedef {Object} RangeEngineCallbacks
 * @property {(jobId: string, snapshot: Record<string, any>) => void} onProgress
 * @property {(jobId: string, payload: { file: File, filename: string, sizeBytes: number, expectedSize: number | null, restartReason?: string }) => Promise<void> | void} onReadyForHandoff
 * @property {(jobId: string, err: { state: string, errorCode: string, errorMessage: string }) => Promise<void> | void} onError
 */

/**
 * googlevideo.com mobile-client URLs reject desktop YouTube cookies with HTTP 403.
 * @param {string} url
 * @returns {RequestCredentials}
 */
function credentialsForUrl(url) {
  if (!(typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__) && String(url || '').includes('googlevideo.com')) {
    return 'omit';
  }
  return 'include';
}

export class RangeDownloadEngine {
  /**
   * @param {{
   *   durableStore?: DurableJobStore,
   *   fetchImpl?: typeof fetch,
   *   globalLimiter?: TokenBucketLimiter,
   *   stallTimeoutMs?: number,
   *   networkProbeIntervalMs?: number,
   *   maxChunkRetries?: number,
   *   verifyMedia?: boolean
   * }} [opts]
   */
  constructor(opts = {}) {
    this.store = opts.durableStore || new DurableJobStore();
    this._fetch = opts.fetchImpl || ((input, init) => fetch(input, init));
    this.globalLimiter = opts.globalLimiter || new TokenBucketLimiter(0);
    this._stallTimeoutMs = opts.stallTimeoutMs ?? 6000;
    this._networkProbeIntervalMs = opts.networkProbeIntervalMs ?? 1200;
    this._maxChunkRetries = opts.maxChunkRetries ?? 6;
    this._verifyMedia = opts.verifyMedia !== false;

    /**
     * Active in-memory run handles (crash-only: losing this map is equivalent to pausing!).
     * @type {Map<string, {
     *   controller: AbortController,
     *   paused: boolean,
     *   canceled: boolean,
     *   limiter: TokenBucketLimiter,
     *   speedMeter: SpeedMeter,
     *   inFlightBytes: Map<number, number>,
     *   restartReason: string,
     *   validatorRestarts: number,
     *   lastActivityAt: number,
     *   backoffUntil: number,
     *   throttleStreak: number,
     *   activeLimit: number
     * }>}
     */
    this._runs = new Map();
    /** @type {Set<string>} Synchronous single-flight guard across async startJob/resumeJob preambles */
    this._startingJobs = new Set();
  }

  /**
   * Adjust global bandwidth cap live (bytes/sec, 0 = unlimited).
   * @param {number} bytesPerSec
   */
  setGlobalSpeedLimit(bytesPerSec) {
    this.globalLimiter.setLimit(bytesPerSec);
  }

  /**
   * Adjust per-job bandwidth cap live (bytes/sec, 0 = unlimited).
   * @param {string} jobId
   * @param {number} bytesPerSec
   */
  async setJobSpeedLimit(jobId, bytesPerSec) {
    const run = this._runs.get(jobId);
    if (run) run.limiter.setLimit(bytesPerSec);
    try {
      await this.store.journal.mutateJob(jobId, (cur) => {
        cur.speedLimitBps = Math.max(0, Number(bytesPerSec) || 0);
        return cur;
      });
    } catch {
      // job may not exist in journal yet
    }
  }

  /** @returns {string[]} */
  getActiveJobIds() {
    return Array.from(this._runs.keys());
  }

  /**
   * Transition job state in the journal strictly via `assertTransition`, emitting UI progress.
   * @param {string} jobId
   * @param {import('../storage/journal.js').JobState} nextState
   * @param {{ errorCode?: string, errorMessage?: string, resumable?: boolean, completedAt?: number | null }} [extra]
   * @returns {Promise<import('../storage/journal.js').JournalJobRecord>}
   */
  async _transitionState(jobId, nextState, extra = {}) {
    return await this.store.journal.mutateJob(jobId, (cur) => {
      assertTransition(cur.state, nextState);
      cur.state = nextState;
      if (extra.errorCode !== undefined) cur.errorCode = extra.errorCode;
      if (extra.errorMessage !== undefined) cur.errorMessage = extra.errorMessage;
      if (extra.resumable !== undefined) cur.resumable = extra.resumable;
      if (extra.completedAt !== undefined) cur.completedAt = extra.completedAt;
      return cur;
    });
  }

  /**
   * Emit a consistent progress snapshot for UI & storage sync.
   * @param {import('../storage/journal.js').JournalJobRecord} rec
   * @param {RangeEngineCallbacks} callbacks
   * @param {number} [overrideDownloadedBytes]
   */
  _emitSnapshot(rec, callbacks, overrideDownloadedBytes) {
    const run = this._runs.get(rec.id);
    let doneBytes = 0;
    let doneChunks = 0;
    for (const c of rec.chunks) {
      if (c.state === 'done') {
        doneBytes += c.length;
        doneChunks++;
      }
    }
    let inFlight = 0;
    if (run) {
      for (const b of run.inFlightBytes.values()) inFlight += b;
    }
    const downloadedBytes = overrideDownloadedBytes != null
      ? overrideDownloadedBytes
      : (rec.totalSize != null ? Math.min(rec.totalSize, doneBytes + inFlight) : doneBytes + inFlight);
    const totalBytes = rec.totalSize || 0;
    const rawPct = totalBytes > 0
      ? Math.min(rec.state === JOB_STATES.DONE ? 100 : 99, Math.round((downloadedBytes / totalBytes) * 100))
      : (rec.chunks.length > 0 ? Math.min(99, Math.round((doneChunks / rec.chunks.length) * 100)) : 0);

    const speedBps = rec.state === JOB_STATES.DOWNLOADING && run ? run.speedMeter.getBytesPerSec() : 0;
    const eta = speedBps > 0 && totalBytes > downloadedBytes
      ? Math.round((totalBytes - downloadedBytes) / speedBps)
      : 0;

    callbacks.onProgress(rec.id, {
      state: rec.state,
      status: stateToLegacyStatus(rec.state),
      progress: rec.state === JOB_STATES.VERIFYING || rec.state === JOB_STATES.HANDOFF ? Math.max(96, rawPct) : rawPct,
      speedBps,
      eta,
      downloadedBytes,
      totalBytes,
      resumable: rec.resumable,
      segmentsDone: doneChunks,
      segmentsTotal: rec.chunks.length,
      chunkMap: encodeChunkMap(rec.chunks),
      connections: rec.connections || 0,
      speedLimitBps: rec.speedLimitBps || 0,
      errorCode: rec.errorCode || '',
      error: rec.errorMessage || '',
      restartReason: run?.restartReason || ''
    });
  }

  /**
   * Probe URL via HEAD (falling back to GET Range: bytes=0-0) to determine size, Range support,
   * ETag, Last-Modified, server digests, and content type.
   * @param {string} url
   * @param {AbortSignal} signal
   * @returns {Promise<{
   *   totalSize: number | null,
   *   resumable: boolean,
   *   etag: string,
   *   lastModified: string,
   *   digestHeader: string,
   *   contentType: string
   * }>}
   */
  async probeUrl(url, signal, jobHeaders = {}) {
    const PROBE_TIMEOUT_MS = 12000;
    /** @type {Record<string, string>} */
    const baseHeaders = {};
    const ref = jobHeaders.referer || jobHeaders.Referer;
    const origin = jobHeaders.origin || jobHeaders.Origin;
    if (ref) baseHeaders.Referer = ref;
    if (origin) baseHeaders.Origin = origin;

    let attempts = 0;
    while (attempts < 5) {
      if (signal.aborted) throw new DloaderError(ERROR_CODES.CANCELLED, 'Aborted');
      attempts++;

      /** @param {AbortSignal} parent */
      const withTimeout = (parent) => {
        const ac = new AbortController();
        const onParent = () => ac.abort();
        parent.addEventListener('abort', onParent, { once: true });
        const timer = setTimeout(() => ac.abort(), PROBE_TIMEOUT_MS);
        return {
          signal: ac.signal,
          clear() {
            clearTimeout(timer);
            parent.removeEventListener('abort', onParent);
          }
        };
      };

      /** @param {Promise<Response>} fetchPromise */
      const raceTimeout = (fetchPromise) => {
        const timeoutPromise = new Promise((_, reject) => {
          setTimeout(() => reject(new Error('Probe timed out')), PROBE_TIMEOUT_MS + 100);
        });
        return /** @type {Promise<Response>} */ (Promise.race([fetchPromise, timeoutPromise]));
      };

      // 1. Cheap HEAD probe first
      let headResp = null;
      const headGate = withTimeout(signal);
      const creds = credentialsForUrl(url);
      try {
        headResp = await raceTimeout(
          this._fetch(url, {
            method: 'HEAD',
            credentials: creds,
            headers: { ...baseHeaders },
            signal: headGate.signal
          })
        );
      } catch (err) {
        headGate.clear();
        if (signal.aborted) throw new DloaderError(ERROR_CODES.CANCELLED, 'Aborted');
        if (attempts >= 2) {
          throw new DloaderError(
            ERROR_CODES.NETWORK_OFFLINE,
            `Probe timed out or failed talking to media host (${err?.message || 'network error'})`
          );
        }
        await abortableSleep(400 * attempts, signal);
        continue;
      }
      headGate.clear();

      if (headResp.status === 410) {
        throw new DloaderError(ERROR_CODES.URL_EXPIRED, `Probe failed with HTTP ${headResp.status}`);
      }
      if (headResp.status === 429 || (headResp.status >= 500 && headResp.status <= 599)) {
        const waitMs = parseRetryAfterMs(headResp.headers.get('retry-after'), Math.min(15000, 1000 * (2 ** (attempts - 1))));
        await abortableSleep(waitMs, signal);
        continue;
      }

      if (headResp.ok) {
        const acceptRanges = (headResp.headers.get('accept-ranges') || '').toLowerCase();
        const clRaw = headResp.headers.get('content-length');
        const totalSize = clRaw && /^\d+$/.test(clRaw.trim()) ? Number(clRaw.trim()) : null;
        const etag = (headResp.headers.get('etag') || '').trim();
        const lastModified = (headResp.headers.get('last-modified') || '').trim();
        const contentType = (headResp.headers.get('content-type') || '').trim();
        assertMediaContentType(contentType, 'Probe (HEAD)');
        const parsedDigest = parseServerDigestHeader(headResp.headers);
        const digestHeader = parsedDigest ? JSON.stringify(parsedDigest) : '';

        if (acceptRanges === 'bytes' && totalSize != null && totalSize > 0) {
          return { totalSize, resumable: true, etag, lastModified, digestHeader, contentType };
        }
        if (acceptRanges === 'none') {
          return { totalSize, resumable: false, etag, lastModified, digestHeader, contentType };
        }
      }

      // 2. Fallback: GET with Range: bytes=0-0 (also recovers CDNs that reject HEAD with 403)
      const getGate = withTimeout(signal);
      try {
        const getResp = await raceTimeout(
          this._fetch(url, {
            method: 'GET',
            credentials: creds,
            headers: { ...baseHeaders, Range: 'bytes=0-0' },
            signal: getGate.signal
          })
        );
        if (getResp.status === 403 || getResp.status === 410) {
          throw new DloaderError(ERROR_CODES.URL_EXPIRED, `Probe failed with HTTP ${getResp.status}`);
        }
        if (getResp.status === 429 || (getResp.status >= 500 && getResp.status <= 599)) {
          const waitMs = parseRetryAfterMs(getResp.headers.get('retry-after'), Math.min(15000, 1000 * (2 ** (attempts - 1))));
          await abortableSleep(waitMs, signal);
          continue;
        }

        if (!getResp.ok && getResp.status !== 206) {
          await getResp.body?.cancel().catch(() => {});
          throw new DloaderError(ERROR_CODES.HTTP_ERROR, `Probe failed with HTTP ${getResp.status}`);
        }

        const etag = (getResp.headers.get('etag') || '').trim();
        const lastModified = (getResp.headers.get('last-modified') || '').trim();
        const contentType = (getResp.headers.get('content-type') || '').trim();
        assertMediaContentType(contentType, 'Probe (GET)');
        const parsedDigest = parseServerDigestHeader(getResp.headers);
        const digestHeader = parsedDigest ? JSON.stringify(parsedDigest) : '';

        if (getResp.status === 206) {
          const cr = parseContentRange(getResp.headers.get('content-range'));
          const totalSize = cr?.total ?? null;
          await getResp.body?.cancel().catch(() => {});
          return {
            totalSize,
            resumable: totalSize != null && totalSize > 0,
            etag,
            lastModified,
            digestHeader,
            contentType
          };
        }

        // Server ignored Range and returned 200 -> honestly non-resumable
        const clRaw = getResp.headers.get('content-length');
        const totalSize = clRaw && /^\d+$/.test(clRaw.trim()) ? Number(clRaw.trim()) : null;
        await getResp.body?.cancel().catch(() => {});
        return {
          totalSize,
          resumable: false,
          etag,
          lastModified,
          digestHeader,
          contentType
        };
      } catch (err) {
        if (err instanceof DloaderError) throw err;
        if (signal.aborted) throw new DloaderError(ERROR_CODES.CANCELLED, 'Aborted');
        if (attempts >= 2) {
          throw new DloaderError(
            ERROR_CODES.NETWORK_OFFLINE,
            `Range probe timed out or failed (${err?.message || 'network error'})`
          );
        }
        await abortableSleep(400 * attempts, signal);
      } finally {
        getGate.clear();
      }
    }

    throw new DloaderError(ERROR_CODES.HTTP_ERROR, 'Server probe exhausted retries');
  }

  /**
   * Wait until network connectivity to the SAME media host returns (never calls third-party hosts).
   * @param {string} jobId
   * @param {string} url
   * @param {AbortSignal} signal
   * @param {RangeEngineCallbacks} callbacks
   */
  async _waitForNetworkRecovery(jobId, url, signal, callbacks) {
    const rec = await this._transitionState(jobId, JOB_STATES.WAITING_NETWORK, {
      errorCode: ERROR_CODES.NETWORK_OFFLINE,
      errorMessage: 'Waiting for network connection…'
    });
    this._emitSnapshot(rec, callbacks);

    while (!signal.aborted) {
      // Wait for browser `online` event OR next same-host probe tick
      await new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(new Error('Aborted'));
          return;
        }
        const onAbort = () => {
          cleanup();
          reject(new Error('Aborted'));
        };
        const onOnline = () => {
          cleanup();
          resolve(undefined);
        };
        const timer = setTimeout(() => {
          cleanup();
          resolve(undefined);
        }, this._networkProbeIntervalMs);
        const cleanup = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          if (typeof self !== 'undefined' && typeof self.removeEventListener === 'function') {
            self.removeEventListener('online', onOnline);
          }
        };
        signal.addEventListener('abort', onAbort, { once: true });
        if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
          self.addEventListener('online', onOnline, { once: true });
        }
      });

      if (signal.aborted) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        continue;
      }

      // Probe the SAME media host only (fall back to tiny ranged GET if CDN rejects HEAD)
      const probeAc = new AbortController();
      const onParentAbort = () => probeAc.abort();
      signal.addEventListener('abort', onParentAbort, { once: true });
      const probeTimer = setTimeout(() => probeAc.abort(), 3500);
      try {
        let resp;
        try {
          resp = await this._fetch(url, { method: 'HEAD', credentials: credentialsForUrl(url), signal: probeAc.signal });
        } catch (headErr) {
          if (probeAc.signal.aborted) throw headErr;
          resp = await this._fetch(url, {
            method: 'GET',
            headers: { Range: 'bytes=0-0' },
            credentials: credentialsForUrl(url),
            signal: probeAc.signal
          });
          await resp.body?.cancel().catch(() => {});
        }
        clearTimeout(probeTimer);
        signal.removeEventListener('abort', onParentAbort);
        if (resp.status === 403 || resp.status === 410) {
          throw new DloaderError(ERROR_CODES.URL_EXPIRED, `URL expired while offline (HTTP ${resp.status})`);
        }
        // Any HTTP response confirms the media host is reachable again!
        const resumed = await this._transitionState(jobId, JOB_STATES.DOWNLOADING, {
          errorCode: '',
          errorMessage: ''
        });
        this._emitSnapshot(resumed, callbacks);
        return;
      } catch (err) {
        clearTimeout(probeTimer);
        signal.removeEventListener('abort', onParentAbort);
        if (err instanceof DloaderError && err.code === ERROR_CODES.URL_EXPIRED) {
          throw err;
        }
        // Still offline; loop again
      }
    }
  }

  /**
   * Fetch one exact byte-range chunk with stall watchdog, If-Range validator enforcement,
   * Content-Range validation, truncation detection, and live token-bucket rate limiting.
   * @param {import('../storage/journal.js').JournalJobRecord} rec
   * @param {import('../storage/journal.js').ChunkRecord} chunk
   * @param {AbortSignal} parentSignal
   * @param {RangeEngineCallbacks} callbacks
   * @returns {Promise<Uint8Array>}
   */
  async _fetchChunkBytes(rec, chunk, parentSignal, callbacks) {
    const run = this._runs.get(rec.id);
    if (!run) throw new DloaderError(ERROR_CODES.CANCELLED, 'Run aborted');

    const start = chunk.offset;
    const end = chunk.offset + chunk.length - 1;
    const ifRange = rec.validators.etag || rec.validators.lastModified || '';

    const chunkAc = new AbortController();
    let stalled = false;
    const onParentAbort = () => chunkAc.abort();
    parentSignal.addEventListener('abort', onParentAbort, { once: true });

    /** @type {ReturnType<typeof setTimeout> | null} */
    let stallTimer = null;
    const resetStallTimer = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        stalled = true;
        chunkAc.abort();
      }, this._stallTimeoutMs);
    };

    resetStallTimer();
    let lastEmitTs = Date.now();

    try {
      /** @type {Record<string, string>} */
      const reqHeaders = { Range: `bytes=${start}-${end}` };
      if (ifRange) reqHeaders['If-Range'] = ifRange;

      const resp = await this._fetch(rec.source.url, {
        method: 'GET',
        credentials: credentialsForUrl(rec.source.url),
        headers: reqHeaders,
        signal: chunkAc.signal
      });
      resetStallTimer();

      if (resp.status === 403 || resp.status === 410) {
        await resp.body?.cancel().catch(() => {});
        throw new DloaderError(ERROR_CODES.URL_EXPIRED, `Chunk ${chunk.index} rejected with HTTP ${resp.status}`);
      }

      if (resp.status === 429 || (resp.status >= 500 && resp.status <= 599)) {
        await resp.body?.cancel().catch(() => {});
        const retryHdr = resp.headers.get('retry-after');
        const retryMs = retryHdr ? parseRetryAfterMs(retryHdr, 1500) : 0;
        throw new DloaderError(ERROR_CODES.HTTP_ERROR, `Server busy/throttled (HTTP ${resp.status})`, {
          details: { status: resp.status, retryAfterMs: retryMs, throttled: true }
        });
      }

      if (resp.status === 416) {
        await resp.body?.cancel().catch(() => {});
        const cr = parseContentRange(resp.headers.get('content-range'));
        if (cr?.total != null && rec.totalSize != null && cr.total !== rec.totalSize) {
          throw new DloaderError(ERROR_CODES.VALIDATOR_CHANGED, 'Server file size changed (HTTP 416)');
        }
        throw new DloaderError(ERROR_CODES.HTTP_ERROR, 'HTTP 416 Range Not Satisfiable');
      }

      const respEtag = (resp.headers.get('etag') || '').trim();
      const respLastMod = (resp.headers.get('last-modified') || '').trim();
      const etagChanged = Boolean(rec.validators.etag && respEtag && respEtag !== rec.validators.etag);
      const lastModChanged = Boolean(!rec.validators.etag && rec.validators.lastModified && respLastMod && respLastMod !== rec.validators.lastModified);

      if (resp.status === 200) {
        await resp.body?.cancel().catch(() => {});
        const clRaw = resp.headers.get('content-length');
        const cl = clRaw && /^\d+$/.test(clRaw.trim()) ? Number(clRaw.trim()) : null;
        if (etagChanged || lastModChanged || (cl != null && rec.totalSize != null && cl !== rec.totalSize)) {
          throw new DloaderError(
            ERROR_CODES.VALIDATOR_CHANGED,
            'Server file changed (ETag/validator mismatch on If-Range)'
          );
        }
        throw new DloaderError(ERROR_CODES.SERVER_NO_RANGE, 'Server returned 200 OK instead of 206 Partial Content');
      }

      if (resp.status !== 206) {
        await resp.body?.cancel().catch(() => {});
        throw new DloaderError(ERROR_CODES.HTTP_ERROR, `Unexpected HTTP ${resp.status} for chunk ${chunk.index}`, {
          details: { status: resp.status }
        });
      }

      assertMediaContentType(resp.headers.get('content-type'), `Chunk ${chunk.index}`);

      if (etagChanged || lastModChanged) {
        await resp.body?.cancel().catch(() => {});
        throw new DloaderError(ERROR_CODES.VALIDATOR_CHANGED, 'Server ETag changed mid-download');
      }

      const cr = parseContentRange(resp.headers.get('content-range'));
      if (!cr || cr.start !== start || cr.end !== end) {
        await resp.body?.cancel().catch(() => {});
        if (cr?.total != null && rec.totalSize != null && cr.total !== rec.totalSize) {
          throw new DloaderError(ERROR_CODES.VALIDATOR_CHANGED, 'Server Content-Range total size changed');
        }
        throw new DloaderError(
          ERROR_CODES.HTTP_ERROR,
          `Content-Range mismatch: expected ${start}-${end}/${rec.totalSize}, got ${resp.headers.get('content-range')}`
        );
      }
      if (cr.total != null && rec.totalSize != null && cr.total !== rec.totalSize) {
        await resp.body?.cancel().catch(() => {});
        throw new DloaderError(ERROR_CODES.VALIDATOR_CHANGED, 'Server total file size changed mid-download');
      }

      const out = new Uint8Array(chunk.length);
      let received = 0;

      const reader = resp.body?.getReader();
      if (!reader) {
        const buf = new Uint8Array(await resp.arrayBuffer());
        resetStallTimer();
        if (buf.byteLength !== chunk.length) {
          throw new DloaderError(ERROR_CODES.HTTP_ERROR, `Truncated chunk body: got ${buf.byteLength}/${chunk.length}`);
        }
        await consumeDualLimits(this.globalLimiter, run.limiter, buf.byteLength, parentSignal);
        run.speedMeter.record(buf.byteLength);
        return buf;
      }

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        resetStallTimer();

        if (received + value.byteLength > chunk.length) {
          await reader.cancel().catch(() => {});
          throw new DloaderError(ERROR_CODES.HTTP_ERROR, `Chunk ${chunk.index} exceeded expected length ${chunk.length}`);
        }

        await consumeDualLimits(this.globalLimiter, run.limiter, value.byteLength, parentSignal);
        out.set(value, received);
        received += value.byteLength;
        run.inFlightBytes.set(chunk.index, received);
        run.speedMeter.record(value.byteLength);

        const now = Date.now();
        if (now - lastEmitTs >= 300) {
          lastEmitTs = now;
          this._emitSnapshot(rec, callbacks);
        }
      }

      if (received !== chunk.length) {
        throw new DloaderError(
          ERROR_CODES.HTTP_ERROR,
          `Truncated body on chunk ${chunk.index}: received ${received}/${chunk.length} bytes`,
          { details: { truncated: true } }
        );
      }

      if (chunk.index === 0) {
        assertNotErrorPayloadBytes(out, 'Chunk 0');
      }

      return out;
    } catch (err) {
      if (stalled && !parentSignal.aborted) {
        throw new DloaderError(ERROR_CODES.STALLED, `Chunk ${chunk.index} stalled (no bytes for ${this._stallTimeoutMs}ms)`);
      }
      if (parentSignal.aborted) {
        throw new DloaderError(ERROR_CODES.CANCELLED, 'Aborted');
      }
      throw err;
    } finally {
      if (stallTimer) clearTimeout(stallTimer);
      parentSignal.removeEventListener('abort', onParentAbort);
      run.inFlightBytes.delete(chunk.index);
    }
  }

  /**
   * Single-stream OPFS download for servers that do not support Range (`resumable: false`).
   * Streams directly to OPFS `payload.bin` in bounded slices (never buffers whole file in RAM).
   * @param {import('../storage/journal.js').JournalJobRecord} rec
   * @param {AbortSignal} parentSignal
   * @param {RangeEngineCallbacks} callbacks
   */
  async _runUnresumableStream(rec, parentSignal, callbacks) {
    const run = this._runs.get(rec.id);
    if (!run) throw new DloaderError(ERROR_CODES.CANCELLED, 'Aborted');

    const streamAc = new AbortController();
    let stalled = false;
    const onParentAbort = () => streamAc.abort();
    parentSignal.addEventListener('abort', onParentAbort, { once: true });

    /** @type {ReturnType<typeof setTimeout> | null} */
    let stallTimer = null;
    const resetStallTimer = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        stalled = true;
        streamAc.abort();
      }, this._stallTimeoutMs);
    };

    resetStallTimer();
    const hasher = createCrc32();
    let writtenOffset = 0;
    let lastEmitTs = Date.now();

    try {
      const resp = await this._fetch(rec.source.url, {
        method: 'GET',
        credentials: credentialsForUrl(rec.source.url),
        signal: streamAc.signal
      });
      resetStallTimer();

      if (resp.status === 403 || resp.status === 410) {
        throw new DloaderError(ERROR_CODES.URL_EXPIRED, `HTTP ${resp.status} on stream`);
      }
      if (!resp.ok) {
        throw new DloaderError(ERROR_CODES.HTTP_ERROR, `HTTP ${resp.status} on non-resumable stream`);
      }

      assertMediaContentType(resp.headers.get('content-type'), 'Stream');

      const clRaw = resp.headers.get('content-length');
      const expectedLen = clRaw && /^\d+$/.test(clRaw.trim()) ? Number(clRaw.trim()) : rec.totalSize;
      if (expectedLen != null && expectedLen > 0) {
        await this.store.opfs.checkAvailableSpace(expectedLen * 2, { label: rec.filename });
      }

      // Ensure payload.bin exists and starts at 0
      const handle = await this.store.opfs.openRangeHandle(rec.id, { totalSize: expectedLen });
      handle.truncate(0);
      handle.flush();

      const reader = resp.body?.getReader();
      if (!reader) {
        const all = new Uint8Array(await resp.arrayBuffer());
        assertNotErrorPayloadBytes(all, 'Stream');
        await this.store.opfs.checkAvailableSpace(all.byteLength * 2, { label: rec.filename });
        await this.store.opfs.writeRangeChunk(rec.id, 0, all, { totalSize: all.byteLength });
        hasher.update(all);
        writtenOffset = all.byteLength;
      } else {
        // Accumulate into bounded 512 KB flush buffer so OPFS writes stay fast and RAM stays O(1)
        const flushBuf = new Uint8Array(512 * 1024);
        let bufUsed = 0;
        let lastQuotaCheckOffset = 0;

        const flushSlice = async () => {
          if (bufUsed === 0) return;
          const slice = flushBuf.subarray(0, bufUsed);
          if (writtenOffset === 0) {
            assertNotErrorPayloadBytes(slice, 'Stream');
          }
          if (writtenOffset - lastQuotaCheckOffset >= 4 * 1024 * 1024) {
            lastQuotaCheckOffset = writtenOffset;
            const remaining = expectedLen != null && expectedLen > writtenOffset
              ? (expectedLen - writtenOffset) + expectedLen
              : bufUsed * 2;
            await this.store.opfs.checkAvailableSpace(remaining, { label: rec.filename });
          }
          await this.store.opfs.writeRangeChunk(rec.id, writtenOffset, slice);
          hasher.update(slice);
          writtenOffset += bufUsed;
          bufUsed = 0;
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          resetStallTimer();

          await consumeDualLimits(this.globalLimiter, run.limiter, value.byteLength, parentSignal);
          run.speedMeter.record(value.byteLength);

          let pos = 0;
          while (pos < value.byteLength) {
            const take = Math.min(flushBuf.byteLength - bufUsed, value.byteLength - pos);
            flushBuf.set(value.subarray(pos, pos + take), bufUsed);
            bufUsed += take;
            pos += take;
            if (bufUsed === flushBuf.byteLength) {
              await flushSlice();
            }
          }

          const now = Date.now();
          if (now - lastEmitTs >= 300) {
            lastEmitTs = now;
            this._emitSnapshot(rec, callbacks, writtenOffset + bufUsed);
          }
        }
        await flushSlice();
      }

      if (writtenOffset === 0) {
        throw new DloaderError(ERROR_CODES.HTTP_ERROR, 'Server returned empty 0-byte media stream');
      }
      if (expectedLen != null && expectedLen > 0 && writtenOffset !== expectedLen) {
        throw new DloaderError(
          ERROR_CODES.HTTP_ERROR,
          `Truncated non-resumable stream: received ${writtenOffset}/${expectedLen} bytes`
        );
      }

      // Commit single-chunk completion record directly after OPFS flush
      const finalCrc = hasher.digest();
      const updated = await this.store.journal.mutateJob(rec.id, (cur) => {
        cur.totalSize = writtenOffset;
        cur.resumable = false;
        cur.chunks = [{
          index: 0,
          offset: 0,
          length: writtenOffset,
          state: 'done',
          attempts: 1,
          crc32: finalCrc,
          updatedAt: Date.now()
        }];
        return cur;
      });
      this._emitSnapshot(updated, callbacks, writtenOffset);
      return updated;
    } catch (err) {
      if (stalled && !parentSignal.aborted) {
        throw new DloaderError(ERROR_CODES.STALLED, `Non-resumable stream stalled after ${writtenOffset} bytes`);
      }
      if (parentSignal.aborted) {
        throw new DloaderError(ERROR_CODES.CANCELLED, 'Aborted');
      }
      throw err;
    } finally {
      if (stallTimer) clearTimeout(stallTimer);
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }

  /**
   * Verify server-provided cryptographic digest (SHA-256 or MD5) streaming in 256 KB slices.
   * @param {import('../storage/journal.js').JournalJobRecord} rec
   */
  async _verifyServerDigest(rec) {
    if (!rec.validators?.digest) return true;
    /** @type {import('../storage/digests.js').ServerDigestExpectation | null} */
    let expectation = null;
    try {
      expectation = JSON.parse(rec.validators.digest);
    } catch {
      return true;
    }
    if (!expectation || !expectation.expectedHex) return true;

    const totalSize = rec.totalSize || 0;
    if (totalSize <= 0) return true;

    const hasher = expectation.algorithm === 'sha-256' ? createSha256() : createMd5();
    const readBytes = await this.store.opfs.streamReadRange(
      rec.id,
      0,
      totalSize,
      (slice) => { hasher.update(slice); },
      { sliceBytes: 256 * 1024 }
    );
    if (readBytes !== totalSize) return false;
    return hasher.hex() === expectation.expectedHex;
  }

  /**
   * Start a brand-new Range download (probes server, creates durable journal + preallocated OPFS file,
   * then runs the chunk worker pool, verification, and disk-streamed handoff).
   * @param {{
   *   jobId: string,
   *   url: string,
   *   filename: string,
   *   title?: string,
   *   host?: string,
   *   ext?: string,
   *   headers?: Record<string, string>,
   *   format?: Record<string, any>,
   *   pageUrl?: string,
   *   connections?: number,
   *   speedLimitBps?: number,
   *   chunkSize?: number
   * }} spec
   * @param {RangeEngineCallbacks} callbacks
   */
  async startJob(spec, callbacks) {
    if (this._runs.has(spec.jobId) || this._startingJobs.has(spec.jobId)) return;
    this._startingJobs.add(spec.jobId);
    try {
      await this.store.init();
    } catch (initErr) {
      this._startingJobs.delete(spec.jobId);
      throw initErr;
    }
    const runState = {
      controller: new AbortController(),
      paused: false,
      canceled: false,
      limiter: new TokenBucketLimiter(spec.speedLimitBps || 0),
      speedMeter: new SpeedMeter(3000),
      inFlightBytes: new Map(),
      restartReason: '',
      validatorRestarts: 0,
      lastActivityAt: Date.now(),
      backoffUntil: 0,
      throttleStreak: 0,
      activeLimit: Math.max(1, Math.min(16, spec.connections || 4))
    };
    this._runs.set(spec.jobId, runState);

    try {
      // 1. Probe URL (with offline wait if currently offline)
      let probe;
      while (true) {
        try {
          probe = await this.probeUrl(spec.url, runState.controller.signal, spec.headers || {});
          break;
        } catch (err) {
          if (runState.paused || runState.canceled) return;
          if (isNetworkFailure(err)) {
            // Create initial queued job so waiting_network is persisted in journal
            const existing = await this.store.loadOrRecoverJob(spec.jobId);
            if (!existing.record) {
              await this.store.createJob({
                id: spec.jobId,
                layout: 'range',
                source: { url: spec.url, pageUrl: spec.pageUrl || '', headers: spec.headers || {}, format: spec.format || {} },
                totalSize: null,
                resumable: true,
                filename: spec.filename,
                title: spec.title || spec.filename,
                host: spec.host || '',
                ext: spec.ext || 'mp4',
                protocol: 'direct',
                speedLimitBps: spec.speedLimitBps || 0,
                connections: Math.max(1, Math.min(16, spec.connections || 4))
              });
            }
            await this._waitForNetworkRecovery(spec.jobId, spec.url, runState.controller.signal, callbacks);
            continue;
          }
          throw err;
        }
      }

      const host = spec.host || (() => { try { return new URL(spec.url).hostname; } catch { return ''; } })();
      const profile = resolveHostProfile(probe.totalSize || 0, host, spec.chunkSize || 0);
      const connections = Math.max(1, Math.min(profile.maxConnections, spec.connections || 4));

      // Check free space BEFORE starting (staging in OPFS + final browser Downloads copy)
      if (probe.totalSize != null && probe.totalSize > 0) {
        await this.store.opfs.checkAvailableSpace(probe.totalSize * 2, { label: spec.filename });
      }

      const existing = await this.store.loadOrRecoverJob(spec.jobId);
      if (existing.record) {
        // Upgrade the placeholder record created during initial offline wait
        await this.store.journal.mutateJob(spec.jobId, (cur) => {
          cur.totalSize = probe.totalSize;
          cur.resumable = probe.resumable;
          cur.validators = {
            contentLength: probe.totalSize,
            etag: probe.etag,
            lastModified: probe.lastModified,
            digest: probe.digestHeader
          };
          cur.chunks = probe.resumable && probe.totalSize ? buildRangeChunkTable(probe.totalSize, profile.chunkSize) : [];
          cur.connections = connections;
          return cur;
        });
        if (probe.totalSize) {
          await this.store.opfs.openRangeHandle(spec.jobId, { totalSize: probe.totalSize });
        }
      } else {
        await this.store.createJob({
          id: spec.jobId,
          layout: 'range',
          source: {
            url: spec.url,
            pageUrl: spec.pageUrl || '',
            headers: spec.headers || {},
            format: spec.format || {}
          },
          totalSize: probe.totalSize,
          resumable: probe.resumable,
          validators: {
            contentLength: probe.totalSize,
            etag: probe.etag,
            lastModified: probe.lastModified,
            digest: probe.digestHeader
          },
          chunkSize: profile.chunkSize,
          filename: spec.filename,
          title: spec.title || spec.filename,
          host,
          ext: spec.ext || 'mp4',
          protocol: 'direct',
          speedLimitBps: spec.speedLimitBps || 0,
          connections
        });
      }

      await this._executeFromJournal(spec.jobId, callbacks);
      if (runState.paused && !runState.canceled) {
        this.store.opfs.closeRangeHandle(spec.jobId);
        const pausedRec = await this._transitionState(spec.jobId, JOB_STATES.PAUSED);
        this._emitSnapshot(pausedRec, callbacks);
      }
    } catch (err) {
      await this._handleRunError(spec.jobId, err, callbacks);
    } finally {
      this._runs.delete(spec.jobId);
      this._startingJobs.delete(spec.jobId);
    }
  }

  /**
   * Resume an existing job directly from its OPFS + IndexedDB journal (never restarts from zero!).
   * Runs `verifyTail(jobId)` first to validate chunks near any crash/pause boundary.
   * @param {string} jobId
   * @param {RangeEngineCallbacks} callbacks
   * @param {{ newUrl?: string, headers?: Record<string, string>, connections?: number, speedLimitBps?: number }} [opts]
   */
  async resumeJob(jobId, callbacks, opts = {}) {
    if (this._runs.has(jobId) || this._startingJobs.has(jobId)) return;
    this._startingJobs.add(jobId);
    try {
      await this.store.init();

      const loaded = await this.store.loadOrRecoverJob(jobId);
      if (!loaded.record) {
        await callbacks.onError(jobId, {
          state: JOB_STATES.FAILED,
          errorCode: ERROR_CODES.STORAGE_CORRUPT,
          errorMessage: 'Cannot resume: journal and staged files missing'
        });
        return;
      }

      if (loaded.record.state === JOB_STATES.DONE) {
        this._emitSnapshot(loaded.record, callbacks);
        return;
      }

      // Verify tail chunks near crash/pause boundary before fetching missing chunks
      await this.store.verifyTail(jobId, { tailCount: 4 });

      if (opts.newUrl || opts.headers || opts.connections || opts.speedLimitBps !== undefined) {
        await this.store.journal.mutateJob(jobId, (cur) => {
          if (opts.newUrl) cur.source.url = opts.newUrl;
          if (opts.headers) cur.source.headers = { ...(cur.source.headers || {}), ...opts.headers };
          if (opts.connections) {
            const profMax = resolveHostProfile(cur.totalSize || 0, cur.host || '').maxConnections;
            cur.connections = Math.max(1, Math.min(profMax, opts.connections));
          }
          if (opts.speedLimitBps !== undefined) cur.speedLimitBps = Math.max(0, opts.speedLimitBps);
          return cur;
        });
      }

      const refreshed = (await this.store.loadOrRecoverJob(jobId)).record;
      const runState = {
        controller: new AbortController(),
        paused: false,
        canceled: false,
        limiter: new TokenBucketLimiter(refreshed?.speedLimitBps || 0),
        speedMeter: new SpeedMeter(3000),
        inFlightBytes: new Map(),
        restartReason: '',
        validatorRestarts: 0,
        lastActivityAt: Date.now(),
        backoffUntil: 0,
        throttleStreak: 0,
        activeLimit: Math.max(1, Math.min(16, refreshed?.connections || 4))
      };
      this._runs.set(jobId, runState);

      try {
        await this._executeFromJournal(jobId, callbacks);
        if (runState.paused && !runState.canceled) {
          this.store.opfs.closeRangeHandle(jobId);
          const pausedRec = await this._transitionState(jobId, JOB_STATES.PAUSED);
          this._emitSnapshot(pausedRec, callbacks);
        }
      } catch (err) {
        await this._handleRunError(jobId, err, callbacks);
      } finally {
        this._runs.delete(jobId);
      }
    } finally {
      this._startingJobs.delete(jobId);
    }
  }

  /**
   * Core execution loop shared by `startJob` and `resumeJob`.
   * @param {string} jobId
   * @param {RangeEngineCallbacks} callbacks
   */
  async _executeFromJournal(jobId, callbacks) {
    const run = this._runs.get(jobId);
    if (!run) return;

    let repairPasses = 0;

    while (!run.paused && !run.canceled) {
      let rec = (await this.store.loadOrRecoverJob(jobId)).record;
      if (!rec) throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, 'Journal disappeared mid-download');

      if (rec.state === JOB_STATES.DONE) {
        this._emitSnapshot(rec, callbacks);
        return;
      }

      // Sleep/wake: if wall clock jumped far past last activity, re-probe instead of trusting sockets
      if (run.lastActivityAt && Date.now() - run.lastActivityAt > CLOCK_GAP_MS) {
        try {
          await this.probeUrl(rec.source.url, run.controller.signal, rec.source.headers || {});
        } catch (err) {
          if (isNetworkFailure(err)) {
            await this._waitForNetworkRecovery(jobId, rec.source.url, run.controller.signal, callbacks);
          } else {
            throw err;
          }
        }
      }
      run.lastActivityAt = Date.now();

      // Normalize any non-done chunks left in `downloading` or `failed` back to `pending`
      const needsReset = rec.chunks.some((c) => c.state === 'downloading' || c.state === 'failed');
      if (needsReset) {
        rec = await this.store.journal.mutateJob(jobId, (cur) => {
          for (const c of cur.chunks) {
            if (c.state === 'downloading' || c.state === 'failed') c.state = 'pending';
          }
          return cur;
        });
      }

      const allChunksDone = rec.resumable && rec.chunks.length > 0 && rec.chunks.every((c) => c.state === 'done');

      if (!allChunksDone) {
        if (rec.state !== JOB_STATES.DOWNLOADING) {
          rec = await this._transitionState(jobId, JOB_STATES.DOWNLOADING, {
            errorCode: run.restartReason ? ERROR_CODES.VALIDATOR_CHANGED : '',
            errorMessage: run.restartReason
              ? 'Server file changed (ETag mismatch) — restarted cleanly'
              : ''
          });
        }
        this._emitSnapshot(rec, callbacks);

        // Non-resumable single-stream path
        if (!rec.resumable || rec.chunks.length === 0) {
          await this._runUnresumableStream(rec, run.controller.signal, callbacks);
        } else {
          // Parallel Range worker pool
          const outcome = await this._runChunkPool(jobId, callbacks);
          if (run.paused || run.canceled) return;
          if (outcome === 'restart_validator') {
            await this._resetForValidatorChange(jobId, callbacks);
            continue;
          }
          if (outcome === 'fallback_no_range') {
            await this.store.journal.mutateJob(jobId, (cur) => {
              cur.resumable = false;
              cur.errorCode = ERROR_CODES.SERVER_NO_RANGE;
              cur.errorMessage = 'Server ignored Range header — downloading as non-resumable stream';
              return cur;
            });
            const updated = (await this.store.loadOrRecoverJob(jobId)).record;
            if (updated) await this._runUnresumableStream(updated, run.controller.signal, callbacks);
          }
        }
      }

      if (run.paused || run.canceled) return;

      // Re-read before VERIFYING in case handoff confirmation already marked the job DONE
      rec = (await this.store.loadOrRecoverJob(jobId)).record;
      if (!rec) throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, 'Journal disappeared before verify');
      if (rec.state === JOB_STATES.DONE) {
        this._emitSnapshot(rec, callbacks);
        return;
      }

      // Verification pass (size + streaming CRC32 + optional server digest)
      rec = await this._transitionState(jobId, JOB_STATES.VERIFYING);
      this._emitSnapshot(rec, callbacks);

      const vAll = await this.store.verifyAll(jobId, { readSliceBytes: 256 * 1024 });
      if (!vAll.ok) {
        if (repairPasses < 2 && (vAll.corruptIndices.length > 0 || vAll.missingIndices.length > 0)) {
          repairPasses++;
          continue;
        }
        throw new DloaderError(
          ERROR_CODES.STORAGE_CORRUPT,
          `Verification failed: ${vAll.corruptIndices.length} corrupt, ${vAll.missingIndices.length} missing chunks`
        );
      }

      rec = (await this.store.loadOrRecoverJob(jobId)).record;
      if (!rec) throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, 'Journal missing before digest check');

      const digestOk = await this._verifyServerDigest(rec);
      if (!digestOk) {
        throw new DloaderError(
          ERROR_CODES.STORAGE_CORRUPT,
          'Server cryptographic digest (SHA-256/MD5) mismatch — refusing to deliver corrupt file'
        );
      }

      // Post-download media verification (size, non-HTML payload, container/tracks/decode endpoints)
      await verifyStagedMediaFile({
        opfs: this.store.opfs,
        jobId,
        fileName: RANGE_PAYLOAD_FILENAME,
        displayFilename: rec.filename,
        expectedSizeBytes: rec.totalSize,
        requireMediaParse: false
      }).catch((err) => {
        if (this._verifyMedia) throw err;
      });

      // Handoff to browser download manager via zero-RAM disk-backed OPFS File
      const stagedFile = await this.store.opfs.getStagedFile(jobId, RANGE_PAYLOAD_FILENAME);
      await this.store.opfs.checkAvailableSpace(stagedFile.size, { label: `final copy of ${rec.filename}` });

      rec = await this._transitionState(jobId, JOB_STATES.HANDOFF);
      this._emitSnapshot(rec, callbacks);

      await callbacks.onReadyForHandoff(jobId, {
        file: stagedFile,
        filename: rec.filename,
        sizeBytes: stagedFile.size,
        expectedSize: rec.totalSize,
        restartReason: run.restartReason || ''
      });
      return;
    }
  }

  /**
   * Run parallel chunk worker pool until all chunks are `done` or a job-level fault occurs.
   * @param {string} jobId
   * @param {RangeEngineCallbacks} callbacks
   * @returns {Promise<'ok' | 'restart_validator' | 'fallback_no_range'>}
   */
  async _runChunkPool(jobId, callbacks) {
    const run = this._runs.get(jobId);
    if (!run) return 'ok';

    const rec = (await this.store.loadOrRecoverJob(jobId)).record;
    if (!rec) throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, 'Missing journal record');

    const pendingQueue = rec.chunks
      .filter((c) => c.state !== 'done')
      .map((c) => c.index);

    if (pendingQueue.length === 0) return 'ok';

    const poolAc = new AbortController();
    const onRunAbort = () => poolAc.abort();
    run.controller.signal.addEventListener('abort', onRunAbort, { once: true });

    /** @type {unknown} */
    let fatalError = null;
    /** @type {'ok' | 'restart_validator' | 'fallback_no_range'} */
    let specialOutcome = 'ok';
    /** @type {Promise<void> | null} */
    let networkWaitPromise = null;

    const workerCount = Math.max(1, Math.min(rec.connections || 4, pendingQueue.length, 16));
    run.activeLimit = workerCount;

    const worker = async (workerIdx) => {
      while (!poolAc.signal.aborted && !fatalError && specialOutcome === 'ok') {
        if (workerIdx >= run.activeLimit) return;
        if (networkWaitPromise) {
          await networkWaitPromise;
          continue;
        }
        const chunkIdx = pendingQueue.shift();
        if (chunkIdx === undefined) return;

        let attempt = 0;
        let throttleWaits = 0;

        while (!poolAc.signal.aborted && !fatalError && specialOutcome === 'ok') {
          if (networkWaitPromise) {
            await networkWaitPromise;
            continue;
          }
          const sharedWait = run.backoffUntil - Date.now();
          if (sharedWait > 0) {
            await abortableSleep(sharedWait, poolAc.signal).catch(() => {});
            continue;
          }

          const latest = (await this.store.loadOrRecoverJob(jobId)).record;
          const chunk = latest?.chunks[chunkIdx];
          if (!latest || !chunk || chunk.state === 'done') break;

          try {
            const bytes = await this._fetchChunkBytes(latest, chunk, poolAc.signal, callbacks);
            if (poolAc.signal.aborted) return;
            run.throttleStreak = 0;
            if (chunkIdx % 4 === 0) {
              const remainingBytes = latest.chunks
                .filter((c) => c.state !== 'done')
                .reduce((acc, c) => acc + c.length, 0);
              await this.store.opfs.checkAvailableSpace(remainingBytes + (latest.totalSize || 0), { label: latest.filename });
            }
            const committed = await this.store.commitChunk(jobId, chunkIdx, bytes);
            this._emitSnapshot(committed, callbacks);
            break;
          } catch (err) {
            if (run.paused || run.canceled || poolAc.signal.aborted) return;

            if (err instanceof DloaderError && err.code === ERROR_CODES.VALIDATOR_CHANGED) {
              specialOutcome = 'restart_validator';
              poolAc.abort();
              return;
            }
            if (err instanceof DloaderError && err.code === ERROR_CODES.SERVER_NO_RANGE) {
              specialOutcome = 'fallback_no_range';
              poolAc.abort();
              return;
            }
            if (
              err instanceof DloaderError &&
              (err.code === ERROR_CODES.URL_EXPIRED ||
                err.code === ERROR_CODES.QUOTA_EXCEEDED ||
                err.code === ERROR_CODES.DISK_FULL)
            ) {
              fatalError = err;
              poolAc.abort();
              return;
            }

            // 429 / 5xx: honour Retry-After, apply shared exponential backoff, and lower active connections
            if (err instanceof DloaderError && err.details?.throttled) {
              throttleWaits++;
              run.throttleStreak++;
              if (throttleWaits > 8) {
                fatalError = err;
                poolAc.abort();
                return;
              }
              const nextLimit = Math.max(1, Math.floor(run.activeLimit / 2));
              if (nextLimit < run.activeLimit) {
                run.activeLimit = nextLimit;
                const updatedConn = await this.store.journal.mutateJob(jobId, (cur) => {
                  cur.connections = nextLimit;
                  return cur;
                }).catch(() => null);
                if (updatedConn) this._emitSnapshot(updatedConn, callbacks);
              }
              const expMs = Math.min(30000, 600 * (2 ** Math.min(run.throttleStreak - 1, 5)));
              const waitMs = err.details.retryAfterMs && err.details.retryAfterMs > 0 ? err.details.retryAfterMs : expMs;
              run.backoffUntil = Math.max(run.backoffUntil, Date.now() + waitMs);
              await abortableSleep(waitMs, poolAc.signal).catch(() => {});
              continue;
            }

            // Network offline or repeated socket errors -> transition to waiting_network & probe same host
            const isOffline = (typeof navigator !== 'undefined' && navigator.onLine === false) || isNetworkFailure(err);
            attempt++;

            if (isOffline && attempt >= 2) {
              // Put chunk back and coordinate a single shared waiting_network recovery pass
              if (!networkWaitPromise) {
                networkWaitPromise = this._waitForNetworkRecovery(jobId, latest.source.url, run.controller.signal, callbacks)
                  .catch((netErr) => {
                    fatalError = netErr;
                    poolAc.abort();
                  })
                  .finally(() => {
                    networkWaitPromise = null;
                  });
              }
              await networkWaitPromise;
              attempt = 0;
              continue;
            }

            if (attempt > this._maxChunkRetries) {
              fatalError = err;
              poolAc.abort();
              return;
            }

            // Exponential backoff with jitter
            const backoff = Math.min(15000, 350 * (2 ** (attempt - 1)));
            const jitter = Math.floor(Math.random() * 250);
            await abortableSleep(backoff + jitter, poolAc.signal).catch(() => {});
          }
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: workerCount }, (_, idx) => worker(idx)));
    } finally {
      run.controller.signal.removeEventListener('abort', onRunAbort);
    }

    if (fatalError) throw fatalError;
    return specialOutcome;
  }

  /**
   * Handle `validator_changed` cleanly: never mix old & new bytes, record explicit visible reason,
   * wipe stale OPFS file, re-probe v2, and re-fetch once (or fail explicitly if server keeps mutating).
   * @param {string} jobId
   * @param {RangeEngineCallbacks} callbacks
   */
  async _resetForValidatorChange(jobId, callbacks) {
    const run = this._runs.get(jobId);
    if (!run) return;
    run.validatorRestarts++;
    run.restartReason = ERROR_CODES.VALIDATOR_CHANGED;

    if (run.validatorRestarts > 1) {
      throw new DloaderError(
        ERROR_CODES.VALIDATOR_CHANGED,
        'Server file changed repeatedly (ETag mismatch) — aborting to prevent loop'
      );
    }

    const old = (await this.store.loadOrRecoverJob(jobId)).record;
    if (!old) throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, 'Journal missing on validator reset');

    // Wipe stale OPFS data so zero v1 bytes can leak into v2
    await this.store.opfs.removeJobDir(jobId);

    const freshProbe = await this.probeUrl(old.source.url, run.controller.signal, old.source.headers || {});
    const profile = resolveHostProfile(freshProbe.totalSize || 0, old.host);
    const newChunks = freshProbe.resumable && freshProbe.totalSize
      ? buildRangeChunkTable(freshProbe.totalSize, profile.chunkSize)
      : [];

    if (freshProbe.totalSize) {
      await this.store.opfs.openRangeHandle(jobId, { totalSize: freshProbe.totalSize });
    }

    const resetRec = await this.store.journal.mutateJob(jobId, (cur) => {
      cur.totalSize = freshProbe.totalSize;
      cur.resumable = freshProbe.resumable;
      cur.validators = {
        contentLength: freshProbe.totalSize,
        etag: freshProbe.etag,
        lastModified: freshProbe.lastModified,
        digest: freshProbe.digestHeader
      };
      cur.chunks = newChunks;
      cur.errorCode = ERROR_CODES.VALIDATOR_CHANGED;
      cur.errorMessage = 'Server file changed (ETag mismatch) — restarted download from scratch';
      return cur;
    });
    this._emitSnapshot(resetRec, callbacks, 0);
  }

  /**
   * Handle terminal or transitional run errors cleanly.
   * @param {string} jobId
   * @param {unknown} err
   * @param {RangeEngineCallbacks} callbacks
   */
  async _handleRunError(jobId, err, callbacks) {
    const run = this._runs.get(jobId);
    if (run?.paused || run?.canceled) return;
    if (err instanceof DloaderError && err.code === ERROR_CODES.CANCELLED) return;

    const typed = err instanceof DloaderError
      ? err
      : new DloaderError(ERROR_CODES.HTTP_ERROR, err instanceof Error ? err.message : String(err));

    const targetState = typed.code === ERROR_CODES.URL_EXPIRED
      ? JOB_STATES.NEEDS_REFRESH
      : JOB_STATES.FAILED;

    try {
      const updated = await this._transitionState(jobId, targetState, {
        errorCode: typed.code,
        errorMessage: typed.message
      });
      this._emitSnapshot(updated, callbacks);
    } catch {
      // Journal may not exist yet if probe failed before createJob
    }

    await callbacks.onError(jobId, {
      state: targetState,
      errorCode: typed.code,
      errorMessage: typed.message
    });
  }

  /**
   * Pause a running download: aborts in-flight fetches, flushes OPFS, and journals `paused`.
   * Completed chunks remain durably intact so resume never restarts from zero.
   * @param {string} jobId
   * @param {RangeEngineCallbacks} [callbacks]
   */
  async pauseJob(jobId, callbacks) {
    const run = this._runs.get(jobId);
    if (run) {
      run.paused = true;
      run.controller.abort();
    }
    this.store.opfs.closeRangeHandle(jobId);
    try {
      const rec = await this._transitionState(jobId, JOB_STATES.PAUSED);
      if (callbacks) this._emitSnapshot(rec, callbacks);
    } catch {
      // ignore if already paused/absent
    }
  }

  /**
   * Cancel a download and remove all staged OPFS files and journal entries.
   * @param {string} jobId
   */
  async cancelJob(jobId) {
    const run = this._runs.get(jobId);
    if (run) {
      run.canceled = true;
      run.controller.abort();
      this._runs.delete(jobId);
    }
    await this.store.removeJob(jobId);
  }

  /**
   * Persist a renamed output filename into the durable journal so it survives restart and handoff.
   * @param {string} jobId
   * @param {string} filename
   */
  async renameJob(jobId, filename) {
    if (!filename) return;
    await this.store.journal.mutateJob(jobId, (cur) => {
      cur.filename = filename;
      return cur;
    }).catch(() => {});
  }

  /**
   * Update per-job connection count durably and adjust active worker limit live if running.
   * @param {string} jobId
   * @param {number} connections
   */
  async setJobConnections(jobId, connections) {
    const n = Math.max(1, Math.min(16, Math.round(Number(connections) || 4)));
    const run = this._runs.get(jobId);
    if (run) {
      run.activeLimit = n;
    }
    await this.store.journal.mutateJob(jobId, (cur) => {
      cur.connections = n;
      return cur;
    }).catch(() => {});
  }

  /**
   * Called ONLY AFTER the browser confirms the final handed-off file exists on disk with expected size.
   * Marks the journal `done` and cleans up OPFS staging data.
   * @param {string} jobId
   * @param {number} finalSizeBytes
   */
  async confirmHandoffComplete(jobId, finalSizeBytes) {
    await this._transitionState(jobId, JOB_STATES.DONE, {
      completedAt: Date.now()
    }).catch(() => {});
    await this.store.cleanupStaging(jobId);
    return { ok: true, jobId, finalSizeBytes };
  }

  /**
   * Called when browser handoff fails or final file size does not match expected size.
   * Keeps OPFS staging data intact so nothing is lost!
   * @param {string} jobId
   * @param {string} reason
   */
  async markHandoffFailed(jobId, reason) {
    await this._transitionState(jobId, JOB_STATES.FAILED, {
      errorCode: ERROR_CODES.HANDOFF_FAILED,
      errorMessage: reason || 'Browser handoff failed (staged data preserved)'
    }).catch(() => {});
  }
}
