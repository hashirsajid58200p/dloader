// @ts-check
// Crash-Only Segment Download Engine for HLS (.m3u8), DASH (.mpd), and Split (video+audio) Streams.
//
// Core reliability invariants:
// 1. Every segment (init map, video, audio, or split range chunk) is staged as an individual OPFS
//    file and committed strictly via `DurableJobStore.commitChunk()` (`write -> flush -> CRC32 -> strict IDB`).
// 2. Full `segmentPlan` is persisted in the IndexedDB journal so browser kill/close/crash resumes at
//    exact segment boundaries without re-downloading completed segments.
// 3. Hard DRM refusal: detects Widevine, PlayReady, FairPlay, SAMPLE-AES, ClearKey, and CENC and
//    fails immediately with typed `drm_protected`.
// 4. Constant-RAM verification (`verifyAll`) and constant-RAM OPFS assembly (`assembleSegmentJob`)
//    with automatic `.ts` / video-track fallback if MediaBunny remux fails for an unusual codec.
// 5. OPFS staged files are deleted ONLY after `confirmHandoffComplete()` confirms final disk output.

import { CLOCK_GAP_MS } from '../shared/constants.js';
import { DloaderError, ERROR_CODES } from '../shared/errors.js';
import { encodeChunkMap } from '../shared/speed-samples.js';
import { DurableJobStore } from '../storage/durable-store.js';
import { ASSEMBLED_OUTPUT_FILENAME, segmentFilename } from '../storage/opfs.js';
import { assembleSegmentJob } from './assembler.js';
import { assertNotDrm, parseDashManifest, parseHlsManifest } from './manifests.js';
import { assertMediaContentType, assertNotErrorPayloadBytes, parseContentRangeStrict } from './media-guard.js';
import { SpeedMeter, TokenBucketLimiter } from './rate-limiter.js';
import { assertTransition, JOB_STATES, stateToLegacyStatus } from './state-machine.js';

export const DEFAULT_SEGMENT_CONNECTIONS = 4;
export const MAX_SEGMENT_CONNECTIONS = 8;
export const DEFAULT_SEGMENT_STALL_MS = 6000;
const SPLIT_LARGE_CHUNK = 4 * 1024 * 1024;
const SPLIT_SMALL_CHUNK = 1 * 1024 * 1024;
const SPLIT_THRESHOLD = 16 * 1024 * 1024;

/**
 * @typedef {{
 *   index: number,
 *   track: 'video' | 'audio',
 *   isInit: boolean,
 *   url: string,
 *   byteRange: { start: number, end: number } | null,
 *   key: { method: string, uri: string, iv: string | null } | null,
 *   sequence: number,
 *   discontinuitySeq: number,
 *   duration: number,
 *   filename: string
 * }} PlannedSegment
 */

/**
 * @typedef {{
 *   protocol: 'hls' | 'dash' | 'split',
 *   isFmp4: boolean,
 *   isLive: boolean,
 *   livePlaylistUrl?: string,
 *   targetDuration?: number,
 *   expectedDurationSec?: number,
 *   preferredExt: string,
 *   segments: PlannedSegment[]
 * }} SegmentPlan
 */

/**
 * @typedef {Object} SegmentJobStartSpec
 * @property {string} jobId
 * @property {string} url
 * @property {string} [audioUrl]
 * @property {'hls' | 'dash' | 'split'} protocol
 * @property {string} filename
 * @property {string} [title]
 * @property {string} [host]
 * @property {string} [ext]
 * @property {Record<string, string>} [headers]
 * @property {Record<string, any>} [format]
 * @property {string} [pageUrl]
 * @property {number} [connections]
 * @property {number} [speedLimitBps]
 * @property {string} [mediabunnyWorkerUrl]
 */

/**
 * @typedef {Object} SegmentEngineCallbacks
 * @property {(jobId: string, snapshot: Record<string, any>) => void} onProgress
 * @property {(jobId: string, payload: {
 *   file: File,
 *   filename: string,
 *   sizeBytes: number,
 *   expectedSize: number | null,
 *   fallbackWarning?: string
 * }) => Promise<void>} onReadyForHandoff
 * @property {(jobId: string, err: { state: string, errorCode: string, errorMessage: string }) => Promise<void>} onError
 */

/**
 * Sleep that aborts cleanly when `signal` fires.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
function abortableSleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DloaderError(ERROR_CODES.CANCELLED, 'Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(undefined);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DloaderError(ERROR_CODES.CANCELLED, 'Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Parse `Retry-After` HTTP header (integer seconds or HTTP-date) into ms.
 * @param {string | null} header
 * @param {number} [fallbackMs]
 * @returns {number}
 */
function parseRetryAfterMs(header, fallbackMs = 2000) {
  if (!header) return fallbackMs;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.min(60000, Math.max(250, Number.parseInt(trimmed, 10) * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(60000, Math.max(250, dateMs - Date.now()));
  }
  return fallbackMs;
}

/**
 * Check if an error looks like a transient network/socket drop.
 * @param {unknown} err
 * @returns {boolean}
 */
function isNetworkFailure(err) {
  if (!err) return false;
  if (err instanceof DloaderError) {
    return err.code === ERROR_CODES.NETWORK_OFFLINE || err.code === ERROR_CODES.STALLED;
  }
  const msg = String(/** @type {any} */ (err)?.message || err).toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('err_internet_disconnected') ||
    msg.includes('err_network') ||
    msg.includes('err_connection') ||
    msg.includes('err_proxy') ||
    msg.includes('econnreset') ||
    msg.includes('econnrefused') ||
    msg.includes('epipe') ||
    msg.includes('socket') ||
    msg.includes('fetch failed') ||
    msg.includes('premature close') ||
    msg.includes('truncated')
  );
}

/**
 * Strip fake image/HTML headers prepended by streaming CDNs to disguised MPEG-TS segments.
 * Verifies 0x47 sync byte across 3 consecutive 188-byte TS packets so we never false-match.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
export function sanitizeTsSegment(bytes) {
  const len = bytes.length;
  if (len < 188) return bytes;
  if (bytes[0] === 0x47 && (len < 376 || bytes[188] === 0x47)) {
    return bytes;
  }
  // Keep ISOBMFF / fMP4 boxes intact
  if (len >= 8) {
    const tag = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (tag === 'ftyp' || tag === 'styp' || tag === 'moof' || tag === 'sidx' || tag === 'moov') {
      return bytes;
    }
  }
  const scanLimit = Math.min(len - 376, 4096);
  for (let i = 0; i < scanLimit; i++) {
    if (bytes[i] === 0x47 && bytes[i + 188] === 0x47 && bytes[i + 376] === 0x47) {
      return bytes.subarray(i);
    }
  }
  return bytes;
}

/**
 * Parse explicit HLS hex IV (`0x...`) or build RFC 8216 128-bit big-endian media-sequence IV.
 * @param {string | null} hexStr
 * @param {number} sequence
 * @returns {Uint8Array<ArrayBuffer>}
 */
export function parseHlsIv(hexStr, sequence) {
  const iv = new Uint8Array(new ArrayBuffer(16));
  if (hexStr) {
    const clean = hexStr.replace(/^0x/i, '').padStart(32, '0');
    for (let i = 0; i < 16; i++) {
      iv[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
    }
    return iv;
  }
  const view = new DataView(iv.buffer);
  view.setUint32(12, sequence >>> 0, false);
  return iv;
}

/**
 * Encode raw bytes to base64 (Worker + Node safe).
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/**
 * Decode base64 back to Uint8Array.
 * @param {string} b64
 * @returns {Uint8Array<ArrayBuffer>}
 */
function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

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

export class SegmentDownloadEngine {
  /**
   * @param {{
   *   durableStore?: DurableJobStore,
   *   fetchFn?: typeof fetch,
   *   fetchImpl?: typeof fetch,
   *   globalLimiter?: TokenBucketLimiter,
   *   stallTimeoutMs?: number,
   *   networkPollMs?: number,
   *   maxSegmentRetries?: number,
   *   verifyMedia?: boolean
   * }} [opts]
   */
  constructor(opts = {}) {
    this.store = opts.durableStore || new DurableJobStore();
    this._fetch = opts.fetchFn || opts.fetchImpl || globalThis.fetch.bind(globalThis);
    this.globalLimiter = opts.globalLimiter || new TokenBucketLimiter(0);
    this._stallTimeoutMs = Math.max(500, opts.stallTimeoutMs || DEFAULT_SEGMENT_STALL_MS);
    this._networkPollMs = Math.max(200, opts.networkPollMs || 1200);
    this._maxSegmentRetries = opts.maxSegmentRetries ?? 6;
    this._verifyMedia = opts.verifyMedia !== false;

    /**
     * @type {Map<string, {
     *   controller: AbortController,
     *   paused: boolean,
     *   canceled: boolean,
     *   stopLiveCapture: boolean,
     *   limiter: TokenBucketLimiter,
     *   speedMeter: SpeedMeter,
     *   inFlightBytes: Map<number, number>,
     *   keyCryptoCache: Map<string, CryptoKey>,
     *   workerUrl: string,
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

  /** @param {number} bytesPerSec */
  setGlobalSpeedLimit(bytesPerSec) {
    this.globalLimiter.setLimit(bytesPerSec);
  }

  /**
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
      // ignore if job not yet created
    }
  }

  /** @returns {string[]} */
  getActiveJobIds() {
    return Array.from(this._runs.keys());
  }

  /**
   * @param {string} jobId
   * @param {import('../storage/journal.js').JobState} nextState
   * @param {{ errorCode?: string, errorMessage?: string, resumable?: boolean, completedAt?: number | null }} [extra]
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
   * @param {SegmentEngineCallbacks} callbacks
   */
  _emitSnapshot(rec, callbacks) {
    const run = this._runs.get(rec.id);
    let doneBytes = 0;
    let doneSegs = 0;
    for (const c of rec.chunks) {
      if (c.state === 'done') {
        doneBytes += c.length;
        doneSegs++;
      }
    }
    let inFlight = 0;
    if (run) {
      for (const b of run.inFlightBytes.values()) inFlight += b;
    }

    const totalSegs = rec.chunks.length;
    const downloadedBytes = doneBytes + inFlight;
    const avgSegBytes = doneSegs > 0 ? doneBytes / doneSegs : 0;
    const estimatedTotal = rec.totalSize && rec.totalSize > 0
      ? rec.totalSize
      : (totalSegs > 0 && avgSegBytes > 0 ? Math.round(avgSegBytes * totalSegs) : 0);

    let pct = 0;
    if (rec.state === JOB_STATES.DONE) {
      pct = 100;
    } else if (rec.state === JOB_STATES.HANDOFF) {
      pct = 99;
    } else if (rec.state === JOB_STATES.ASSEMBLING) {
      pct = 95;
    } else if (rec.state === JOB_STATES.VERIFYING) {
      pct = 91;
    } else if (totalSegs > 0) {
      pct = Math.min(90, Math.round((doneSegs / totalSegs) * 90));
    }

    const speedBps = rec.state === JOB_STATES.DOWNLOADING && run ? run.speedMeter.getBytesPerSec() : 0;
    const eta = speedBps > 0 && estimatedTotal > downloadedBytes
      ? Math.round((estimatedTotal - downloadedBytes) / speedBps)
      : 0;

    callbacks.onProgress(rec.id, {
      state: rec.state,
      status: stateToLegacyStatus(rec.state),
      progress: pct,
      speedBps,
      eta,
      downloadedBytes,
      totalBytes: estimatedTotal,
      resumable: rec.resumable,
      segmentsDone: doneSegs,
      segmentsTotal: totalSegs,
      chunkMap: encodeChunkMap(rec.chunks),
      connections: rec.connections || 0,
      speedLimitBps: rec.speedLimitBps || 0,
      errorCode: rec.errorCode || '',
      error: rec.errorMessage || ''
    });
  }

  /**
   * Fetch text (playlist / MPD) with stall watchdog and typed 403/410 & 429/503 handling.
   * @param {string} url
   * @param {AbortSignal} parentSignal
   * @returns {Promise<string>}
   */
  async _fetchTextWithRetry(url, parentSignal) {
    let attempts = 0;
    while (attempts < 4) {
      if (parentSignal.aborted) throw new DloaderError(ERROR_CODES.CANCELLED, 'Aborted');
      attempts++;
      const ac = new AbortController();
      const onParent = () => ac.abort();
      parentSignal.addEventListener('abort', onParent, { once: true });
      const timer = setTimeout(() => ac.abort(), Math.max(8000, this._stallTimeoutMs));
      try {
        const resp = await this._fetch(url, { credentials: credentialsForUrl(url), signal: ac.signal });
        clearTimeout(timer);
        parentSignal.removeEventListener('abort', onParent);

        if (resp.status === 403 || resp.status === 410) {
          throw new DloaderError(ERROR_CODES.URL_EXPIRED, `Manifest rejected with HTTP ${resp.status}`);
        }
        if (resp.status === 429 || (resp.status >= 500 && resp.status <= 599)) {
          const retryMs = parseRetryAfterMs(resp.headers.get('retry-after'), Math.min(15000, 1000 * (2 ** (attempts - 1))));
          await abortableSleep(retryMs, parentSignal);
          continue;
        }
        if (!resp.ok) {
          if (attempts >= 4) {
            throw new DloaderError(ERROR_CODES.HTTP_ERROR, `Manifest fetch failed with HTTP ${resp.status}`);
          }
          await abortableSleep(400 * attempts, parentSignal);
          continue;
        }
        return await resp.text();
      } catch (err) {
        clearTimeout(timer);
        parentSignal.removeEventListener('abort', onParent);
        if (parentSignal.aborted) throw new DloaderError(ERROR_CODES.CANCELLED, 'Aborted');
        if (err instanceof DloaderError && err.code === ERROR_CODES.URL_EXPIRED) throw err;
        if (attempts >= 4) {
          if (err instanceof DloaderError) throw err;
          throw new DloaderError(ERROR_CODES.NETWORK_OFFLINE, `Manifest fetch failed: ${/** @type {any} */ (err)?.message || err}`);
        }
        await abortableSleep(400 * attempts, parentSignal);
      }
    }
    throw new DloaderError(ERROR_CODES.NETWORK_OFFLINE, 'Manifest fetch exhausted retries');
  }

  /**
   * Fetch raw binary payload (AES-128 key or segment) with optional Range header, stall watchdog,
   * truncation check, and live token-bucket rate limiting.
   * @param {string} jobId
   * @param {number} segIndex
   * @param {string} url
   * @param {{ start: number, end: number } | null} byteRange
   * @param {AbortSignal} parentSignal
   * @param {SegmentEngineCallbacks} callbacks
   * @param {{ rateLimit?: boolean }} [opts]
   * @returns {Promise<Uint8Array>}
   */
  async _fetchBinary(jobId, segIndex, url, byteRange, parentSignal, callbacks, opts = {}) {
    const run = this._runs.get(jobId);
    const rateLimit = opts.rateLimit !== false;
    const segAc = new AbortController();
    let stalled = false;
    const onParentAbort = () => segAc.abort();
    parentSignal.addEventListener('abort', onParentAbort, { once: true });

    /** @type {ReturnType<typeof setTimeout> | null} */
    let stallTimer = null;
    const resetStall = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        stalled = true;
        segAc.abort();
      }, this._stallTimeoutMs);
    };

    resetStall();
    let lastEmitTs = Date.now();

    try {
      /** @type {Record<string, string>} */
      const headers = {};
      if (byteRange) {
        headers.Range = `bytes=${byteRange.start}-${byteRange.end}`;
      }

      const resp = await this._fetch(url, {
        method: 'GET',
        credentials: credentialsForUrl(url),
        headers,
        signal: segAc.signal
      });
      resetStall();

      if (resp.status === 403 || resp.status === 410) {
        await resp.body?.cancel().catch(() => {});
        throw new DloaderError(ERROR_CODES.URL_EXPIRED, `Segment ${segIndex} rejected with HTTP ${resp.status}`);
      }
      if (resp.status === 429 || (resp.status >= 500 && resp.status <= 599)) {
        await resp.body?.cancel().catch(() => {});
        const retryHdr = resp.headers.get('retry-after');
        const retryMs = retryHdr ? parseRetryAfterMs(retryHdr, 1500) : 0;
        throw new DloaderError(ERROR_CODES.HTTP_ERROR, `Server busy/throttled (HTTP ${resp.status})`, {
          details: { status: resp.status, retryAfterMs: retryMs, throttled: true }
        });
      }
      if (!resp.ok) {
        await resp.body?.cancel().catch(() => {});
        throw new DloaderError(ERROR_CODES.HTTP_ERROR, `Segment ${segIndex} failed with HTTP ${resp.status}`, {
          details: { status: resp.status }
        });
      }

      if (opts.rateLimit !== false) {
        assertMediaContentType(resp.headers.get('content-type'), `Segment ${segIndex}`);
      }

      if (byteRange && resp.status === 206) {
        const cr = parseContentRangeStrict(resp.headers.get('content-range'));
        if (!cr || cr.start !== byteRange.start || cr.end !== byteRange.end) {
          await resp.body?.cancel().catch(() => {});
          throw new DloaderError(
            ERROR_CODES.HTTP_ERROR,
            `Segment ${segIndex} Content-Range mismatch: expected ${byteRange.start}-${byteRange.end}, got ${resp.headers.get('content-range')}`
          );
        }
      }

      const expectedLenFromRange = byteRange ? (byteRange.end - byteRange.start + 1) : 0;
      const clHeader = resp.headers.get('content-length');
      const expectedLenFromCl = clHeader && /^\d+$/.test(clHeader.trim()) ? Number.parseInt(clHeader.trim(), 10) : 0;

      // If we requested a byte range and server returned 200 with full body instead of 206, slice if needed
      const mustSliceFullBody = Boolean(byteRange && resp.status === 200);
      const expectedLen = !mustSliceFullBody
        ? (expectedLenFromCl || expectedLenFromRange)
        : expectedLenFromCl;

      const reader = resp.body?.getReader();
      if (!reader) {
        const raw = new Uint8Array(await resp.arrayBuffer());
        if (mustSliceFullBody && byteRange) {
          if (raw.byteLength < byteRange.end + 1) {
            throw new DloaderError(
              ERROR_CODES.NETWORK_OFFLINE,
              `Truncated byte-range response for segment ${segIndex}`
            );
          }
          const sliced = raw.subarray(byteRange.start, byteRange.end + 1);
          if (opts.rateLimit !== false) assertNotErrorPayloadBytes(sliced, `Segment ${segIndex}`);
          return sliced;
        }
        if (expectedLen > 0 && raw.byteLength !== expectedLen) {
          throw new DloaderError(
            ERROR_CODES.NETWORK_OFFLINE,
            `Truncated segment ${segIndex}: expected ${expectedLen}, got ${raw.byteLength}`
          );
        }
        if (opts.rateLimit !== false) assertNotErrorPayloadBytes(raw, `Segment ${segIndex}`);
        return raw;
      }

      /** @type {Uint8Array[]} */
      const parts = [];
      let received = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        resetStall();
        if (rateLimit && run) {
          await this.globalLimiter.consume(value.byteLength, segAc.signal);
          await run.limiter.consume(value.byteLength, segAc.signal);
        }

        parts.push(value);
        received += value.byteLength;
        if (run && segIndex >= 0) {
          run.inFlightBytes.set(segIndex, received);
          run.speedMeter.record(value.byteLength);
          const now = Date.now();
          if (now - lastEmitTs >= 350) {
            lastEmitTs = now;
            const latest = (await this.store.journal.readJobWithIntegrity(jobId)).record;
            if (latest) this._emitSnapshot(latest, callbacks);
          }
        }
      }

      if (expectedLen > 0 && received !== expectedLen) {
        throw new DloaderError(
          ERROR_CODES.NETWORK_OFFLINE,
          `Truncated segment ${segIndex}: expected ${expectedLen} bytes, received ${received}`
        );
      }

      const combined = new Uint8Array(received);
      let off = 0;
      for (const p of parts) {
        combined.set(p, off);
        off += p.byteLength;
      }

      if (mustSliceFullBody && byteRange) {
        if (combined.byteLength < byteRange.end + 1) {
          throw new DloaderError(
            ERROR_CODES.NETWORK_OFFLINE,
            `Truncated byte-range response for segment ${segIndex}`
          );
        }
        const sliced = combined.subarray(byteRange.start, byteRange.end + 1);
        if (opts.rateLimit !== false) assertNotErrorPayloadBytes(sliced, `Segment ${segIndex}`);
        return sliced;
      }

      if (opts.rateLimit !== false) assertNotErrorPayloadBytes(combined, `Segment ${segIndex}`);
      return combined;
    } catch (err) {
      if (stalled && !parentSignal.aborted) {
        throw new DloaderError(
          ERROR_CODES.STALLED,
          `Segment ${segIndex} stalled for ${this._stallTimeoutMs}ms`
        );
      }
      if (parentSignal.aborted) {
        throw new DloaderError(ERROR_CODES.CANCELLED, 'Aborted');
      }
      throw err;
    } finally {
      if (stallTimer) clearTimeout(stallTimer);
      parentSignal.removeEventListener('abort', onParentAbort);
      if (run && segIndex >= 0) run.inFlightBytes.delete(segIndex);
    }
  }

  /**
   * Fetch (or load from journal cache) and import an HLS AES-128 CryptoKey.
   * @param {string} jobId
   * @param {string} keyUri
   * @param {AbortSignal} signal
   * @param {SegmentEngineCallbacks} callbacks
   * @returns {Promise<CryptoKey>}
   */
  async _getAes128Key(jobId, keyUri, signal, callbacks) {
    const run = this._runs.get(jobId);
    const cached = run?.keyCryptoCache.get(keyUri);
    if (cached) return cached;

    // Check persisted journal key cache first (survives browser restart!)
    const loaded = await this.store.loadOrRecoverJob(jobId);
    const persistedB64 = loaded.record?.source?.params?.keyCache?.[keyUri];
    if (typeof persistedB64 === 'string' && persistedB64) {
      const rawKey = base64ToBytes(persistedB64);
      const imported = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-CBC' }, false, ['decrypt']);
      run?.keyCryptoCache.set(keyUri, imported);
      return imported;
    }

    const rawBytes = await this._fetchBinary(jobId, -1, keyUri, null, signal, callbacks, { rateLimit: false });
    if (rawBytes.byteLength !== 16) {
      throw new DloaderError(
        ERROR_CODES.EXTRACTOR_FAILED,
        `Invalid AES-128 key length (${rawBytes.byteLength} bytes) from ${keyUri}`
      );
    }

    const keyBuf = new Uint8Array(new ArrayBuffer(16));
    keyBuf.set(rawBytes);
    const imported = await crypto.subtle.importKey('raw', keyBuf, { name: 'AES-CBC' }, false, ['decrypt']);
    run?.keyCryptoCache.set(keyUri, imported);

    // Persist key bytes in journal params so resume after restart works without re-fetching
    await this.store.journal.mutateJob(jobId, (cur) => {
      cur.source.params = cur.source.params || {};
      cur.source.params.keyCache = cur.source.params.keyCache || {};
      cur.source.params.keyCache[keyUri] = bytesToBase64(keyBuf);
      return cur;
    });

    return imported;
  }

  /**
   * Probe a direct URL (used for `split` or DASH `BaseURL` single-file tracks) to determine size & Range support.
   * Uses AbortSignal + Promise.race so a hung TCP/TLS (seen on some Firefox ↔ CDN paths) cannot
   * leave the job stuck at Starting forever even if `fetch` ignores abort.
   * @param {string} url
   * @param {AbortSignal} signal
   * @param {Record<string, string>} [jobHeaders]
   * @returns {Promise<{ totalSize: number | null, resumable: boolean }>}
   */
  async _probeDirectTrack(url, signal, jobHeaders = {}) {
    const PROBE_TIMEOUT_MS = 12000;
    const ac = new AbortController();
    const onParent = () => ac.abort();
    signal.addEventListener('abort', onParent, { once: true });
    const timer = setTimeout(() => ac.abort(), PROBE_TIMEOUT_MS);
    /** @type {Record<string, string>} */
    const headers = { Range: 'bytes=0-0' };
    const ref = jobHeaders.referer || jobHeaders.Referer;
    const origin = jobHeaders.origin || jobHeaders.Origin;
    // Best-effort: some browsers forbid setting Referer via fetch; DNR/webRequest still cover it.
    if (ref) headers.Referer = ref;
    if (origin) headers.Origin = origin;
    try {
      const fetchPromise = this._fetch(url, {
        method: 'GET',
        headers,
        credentials: credentialsForUrl(url),
        signal: ac.signal
      });
      const timeoutPromise = new Promise((_, reject) => {
        setTimeout(() => reject(new Error('Track probe timed out')), PROBE_TIMEOUT_MS + 100);
      });
      const resp = /** @type {Response} */ (await Promise.race([fetchPromise, timeoutPromise]));
      await resp.body?.cancel().catch(() => {});
      if (resp.status === 403 || resp.status === 410) {
        throw new DloaderError(ERROR_CODES.URL_EXPIRED, `Track probe rejected with HTTP ${resp.status}`);
      }
      if (resp.status === 206) {
        assertMediaContentType(resp.headers.get('content-type'), 'Track probe');
        const cr = resp.headers.get('content-range') || '';
        const m = /bytes\s+\d+-\d+\/(\d+)/i.exec(cr);
        const total = m ? Number.parseInt(m[1], 10) : null;
        return { totalSize: total && total > 0 ? total : null, resumable: Boolean(total && total > 0) };
      }
      if (resp.ok) {
        assertMediaContentType(resp.headers.get('content-type'), 'Track probe');
        const cl = resp.headers.get('content-length');
        const total = cl && /^\d+$/.test(cl.trim()) ? Number.parseInt(cl.trim(), 10) : null;
        return { totalSize: total && total > 0 ? total : null, resumable: false };
      }
      throw new DloaderError(ERROR_CODES.HTTP_ERROR, `Track probe failed with HTTP ${resp.status}`);
    } catch (err) {
      if (err instanceof DloaderError) throw err;
      throw new DloaderError(ERROR_CODES.NETWORK_OFFLINE, `Track probe failed: ${/** @type {any} */ (err)?.message || err}`);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onParent);
    }
  }

  /**
   * Expand a single-file URL into durable range-chunked `PlannedSegment` entries.
   * @param {string} url
   * @param {'video' | 'audio'} track
   * @param {number} startIndex
   * @param {AbortSignal} signal
   * @param {Record<string, string>} [jobHeaders]
   * @returns {Promise<{ segments: PlannedSegment[], totalSize: number | null, resumable: boolean }>}
   */
  async _planDirectTrackSegments(url, track, startIndex, signal, jobHeaders = {}) {
    const probe = await this._probeDirectTrack(url, signal, jobHeaders);
    const prefix = track === 'audio' ? 'aud' : 'vid';
    /** @type {PlannedSegment[]} */
    const segments = [];

    if (probe.resumable && probe.totalSize && probe.totalSize > 0) {
      const step = probe.totalSize >= SPLIT_THRESHOLD ? SPLIT_LARGE_CHUNK : SPLIT_SMALL_CHUNK;
      const count = Math.ceil(probe.totalSize / step);
      for (let i = 0; i < count; i++) {
        const start = i * step;
        const end = Math.min(probe.totalSize - 1, start + step - 1);
        const idx = startIndex + i;
        segments.push({
          index: idx,
          track,
          isInit: false,
          url,
          byteRange: { start, end },
          key: null,
          sequence: i,
          discontinuitySeq: 0,
          duration: 0,
          filename: segmentFilename(idx, prefix)
        });
      }
      return { segments, totalSize: probe.totalSize, resumable: true };
    }

    segments.push({
      index: startIndex,
      track,
      isInit: false,
      url,
      byteRange: null,
      key: null,
      sequence: 0,
      discontinuitySeq: 0,
      duration: 0,
      filename: segmentFilename(startIndex, prefix)
    });
    return { segments, totalSize: probe.totalSize, resumable: false };
  }

  /**
   * Build the full durable `SegmentPlan` from an HLS, DASH, or Split job specification.
   * @param {SegmentJobStartSpec} spec
   * @param {AbortSignal} signal
   * @returns {Promise<{ plan: SegmentPlan, totalSize: number | null, resumable: boolean }>}
   */
  async _buildSegmentPlan(spec, signal) {
    if (spec.protocol === 'hls') {
      let playlistUrl = spec.url;
      let audioPlaylistUrl = spec.audioUrl || spec.format?.audioUrl || null;
      let text = await this._fetchTextWithRetry(playlistUrl, signal);
      let parsed = parseHlsManifest(text, playlistUrl);
      assertNotDrm(parsed);

      if (parsed.isMaster) {
        if (parsed.variants.length === 0) {
          throw new DloaderError(ERROR_CODES.EXTRACTOR_FAILED, 'HLS master playlist contains no playable variants');
        }
        const chosen = parsed.variants[0];
        playlistUrl = chosen.url;
        if (!audioPlaylistUrl && chosen.audioUrl) audioPlaylistUrl = chosen.audioUrl;
        text = await this._fetchTextWithRetry(playlistUrl, signal);
        parsed = parseHlsManifest(text, playlistUrl);
        assertNotDrm(parsed);
      }

      if (parsed.segments.length === 0) {
        throw new DloaderError(ERROR_CODES.EXTRACTOR_FAILED, 'No playable segments found in HLS media playlist');
      }

      /** @type {PlannedSegment[]} */
      const planned = [];
      /** @type {string | null} */
      let lastInitKey = null;
      let hasAnyInitMap = false;

      for (const seg of parsed.segments) {
        if (seg.initMap) {
          hasAnyInitMap = true;
          const initKey = `${seg.initMap.url}|${seg.initMap.byteRange ? `${seg.initMap.byteRange.start}-${seg.initMap.byteRange.end}` : ''}`;
          if (initKey !== lastInitKey) {
            lastInitKey = initKey;
            const idx = planned.length;
            planned.push({
              index: idx,
              track: 'video',
              isInit: true,
              url: seg.initMap.url,
              byteRange: seg.initMap.byteRange,
              key: null,
              sequence: -1,
              discontinuitySeq: seg.discontinuitySeq,
              duration: 0,
              filename: segmentFilename(idx, 'init')
            });
          }
        }
        const idx = planned.length;
        planned.push({
          index: idx,
          track: 'video',
          isInit: false,
          url: seg.url,
          byteRange: seg.byteRange,
          key: seg.key ? { method: seg.key.method, uri: seg.key.uri, iv: seg.key.iv } : null,
          sequence: seg.sequence,
          discontinuitySeq: seg.discontinuitySeq,
          duration: seg.duration,
          filename: segmentFilename(idx, 'seg')
        });
      }

      // Optional separate HLS audio media playlist
      if (audioPlaylistUrl) {
        const audioText = await this._fetchTextWithRetry(audioPlaylistUrl, signal);
        const audioParsed = parseHlsManifest(audioText, audioPlaylistUrl);
        assertNotDrm(audioParsed);

        let lastAudioInitKey = null;
        for (const seg of audioParsed.segments) {
          if (seg.initMap) {
            const initKey = `${seg.initMap.url}|${seg.initMap.byteRange ? `${seg.initMap.byteRange.start}-${seg.initMap.byteRange.end}` : ''}`;
            if (initKey !== lastAudioInitKey) {
              lastAudioInitKey = initKey;
              const idx = planned.length;
              planned.push({
                index: idx,
                track: 'audio',
                isInit: true,
                url: seg.initMap.url,
                byteRange: seg.initMap.byteRange,
                key: null,
                sequence: -1,
                discontinuitySeq: seg.discontinuitySeq,
                duration: 0,
                filename: segmentFilename(idx, 'ainit')
              });
            }
          }
          const idx = planned.length;
          planned.push({
            index: idx,
            track: 'audio',
            isInit: false,
            url: seg.url,
            byteRange: seg.byteRange,
            key: seg.key ? { method: seg.key.method, uri: seg.key.uri, iv: seg.key.iv } : null,
            sequence: seg.sequence,
            discontinuitySeq: seg.discontinuitySeq,
            duration: seg.duration,
            filename: segmentFilename(idx, 'aseg')
          });
        }
      }

      return {
        plan: {
          protocol: 'hls',
          isFmp4: hasAnyInitMap,
          isLive: parsed.isLive,
          livePlaylistUrl: parsed.isLive ? playlistUrl : undefined,
          targetDuration: parsed.targetDuration || 4,
          expectedDurationSec: parsed.isLive ? 0 : (parsed.duration || 0),
          preferredExt: spec.ext || 'mp4',
          segments: planned
        },
        totalSize: null,
        resumable: !parsed.isLive
      };
    }

    if (spec.protocol === 'dash') {
      const xml = await this._fetchTextWithRetry(spec.url, signal);
      const parsed = parseDashManifest(xml, spec.url);
      assertNotDrm(parsed);

      const wantVideo = spec.format?.hasVideo !== false;
      const repId = spec.format?.representationId || '';
      const audioRepId = spec.format?.audioRepresentationId || '';

      const videoTrack = wantVideo
        ? (parsed.videoTracks.find((t) => repId && t.id === repId) || parsed.videoTracks[0] || null)
        : null;
      const audioTrack = parsed.audioTracks.find((t) => audioRepId && t.id === audioRepId) || parsed.audioTracks[0] || null;

      if (!videoTrack && !audioTrack) {
        throw new DloaderError(ERROR_CODES.EXTRACTOR_FAILED, 'DASH manifest contains no downloadable tracks');
      }

      /** @type {PlannedSegment[]} */
      const planned = [];
      let totalSize = 0;
      let allSizesKnown = true;
      let resumable = !parsed.isLive;

      const appendDashTrack = async (trackSpec, trackKind) => {
        if (!trackSpec) return;
        const isSingleBaseUrl =
          (trackSpec.addressing === 'baseurl' || trackSpec.addressing === 'base') &&
          trackSpec.segments.length === 1 &&
          !trackSpec.initSegment;

        if (isSingleBaseUrl) {
          const directPlan = await this._planDirectTrackSegments(
            trackSpec.segments[0].url,
            trackKind,
            planned.length,
            signal,
            spec.headers || {}
          );
          planned.push(...directPlan.segments);
          if (directPlan.totalSize != null) totalSize += directPlan.totalSize;
          else allSizesKnown = false;
          if (!directPlan.resumable) resumable = false;
          return;
        }

        allSizesKnown = false;
        const initPrefix = trackKind === 'audio' ? 'ainit' : 'init';
        const segPrefix = trackKind === 'audio' ? 'aseg' : 'seg';

        if (trackSpec.initSegment) {
          const idx = planned.length;
          planned.push({
            index: idx,
            track: trackKind,
            isInit: true,
            url: trackSpec.initSegment.url,
            byteRange: trackSpec.initSegment.byteRange,
            key: null,
            sequence: -1,
            discontinuitySeq: 0,
            duration: 0,
            filename: segmentFilename(idx, initPrefix)
          });
        }

        for (const seg of trackSpec.segments) {
          const idx = planned.length;
          planned.push({
            index: idx,
            track: trackKind,
            isInit: Boolean(seg.isInit),
            url: seg.url,
            byteRange: seg.byteRange,
            key: null,
            sequence: seg.sequence,
            discontinuitySeq: 0,
            duration: seg.duration,
            filename: segmentFilename(idx, seg.isInit ? initPrefix : segPrefix)
          });
        }
      };

      await appendDashTrack(videoTrack, 'video');
      if (wantVideo ? Boolean(audioTrack) : !videoTrack) {
        await appendDashTrack(audioTrack, 'audio');
      }

      return {
        plan: {
          protocol: 'dash',
          isFmp4: true,
          isLive: parsed.isLive,
          expectedDurationSec: parsed.isLive ? 0 : (videoTrack?.duration || parsed.duration || 0),
          preferredExt: videoTrack?.ext || audioTrack?.ext || spec.ext || 'mp4',
          segments: planned
        },
        totalSize: allSizesKnown && totalSize > 0 ? totalSize : null,
        resumable
      };
    }

    // `split` protocol (video URL + audio URL — e.g. YouTube 1080p/4K or DASH BaseURL)
    const videoUrl = spec.url;
    const audioUrl = spec.audioUrl || spec.format?.audioUrl || '';
    const jobHeaders = spec.headers || {};
    const vPlan = await this._planDirectTrackSegments(videoUrl, 'video', 0, signal, jobHeaders);
    const aPlan = audioUrl
      ? await this._planDirectTrackSegments(audioUrl, 'audio', vPlan.segments.length, signal, jobHeaders)
      : { segments: [], totalSize: 0, resumable: true };

    const combinedTotal =
      vPlan.totalSize != null && aPlan.totalSize != null ? vPlan.totalSize + aPlan.totalSize : null;

    return {
      plan: {
        protocol: 'split',
        isFmp4: true,
        isLive: false,
        preferredExt: spec.ext || 'mp4',
        segments: [...vPlan.segments, ...aPlan.segments]
      },
      totalSize: combinedTotal,
      resumable: vPlan.resumable && aPlan.resumable
    };
  }

  /**
   * Wait until the SAME media host becomes reachable again (zero third-party calls).
   * @param {string} jobId
   * @param {string} probeUrl
   * @param {AbortSignal} signal
   * @param {SegmentEngineCallbacks} callbacks
   */
  async _waitForNetworkRecovery(jobId, probeUrl, signal, callbacks) {
    const rec = await this._transitionState(jobId, JOB_STATES.WAITING_NETWORK, {
      errorCode: ERROR_CODES.NETWORK_OFFLINE,
      errorMessage: 'Network offline — waiting for media host to become reachable'
    });
    this._emitSnapshot(rec, callbacks);

    while (!signal.aborted) {
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (typeof self !== 'undefined' && self.removeEventListener) {
            self.removeEventListener('online', finish);
          }
          signal.removeEventListener('abort', finish);
          resolve(undefined);
        };
        const timer = setTimeout(finish, this._networkPollMs);
        if (typeof self !== 'undefined' && self.addEventListener) {
          self.addEventListener('online', finish, { once: true });
        }
        signal.addEventListener('abort', finish, { once: true });
      });

      if (signal.aborted) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) continue;

      const probeAc = new AbortController();
      const onParent = () => probeAc.abort();
      signal.addEventListener('abort', onParent, { once: true });
      const timer = setTimeout(() => probeAc.abort(), 3500);
      try {
        let resp;
        try {
          resp = await this._fetch(probeUrl, { method: 'HEAD', credentials: credentialsForUrl(probeUrl), signal: probeAc.signal });
        } catch (headErr) {
          if (probeAc.signal.aborted) throw headErr;
          resp = await this._fetch(probeUrl, {
            method: 'GET',
            headers: { Range: 'bytes=0-0' },
            credentials: credentialsForUrl(probeUrl),
            signal: probeAc.signal
          });
          await resp.body?.cancel().catch(() => {});
        }
        clearTimeout(timer);
        signal.removeEventListener('abort', onParent);
        if (resp.status === 403 || resp.status === 410) {
          throw new DloaderError(ERROR_CODES.URL_EXPIRED, `URL expired while offline (HTTP ${resp.status})`);
        }
        const resumed = await this._transitionState(jobId, JOB_STATES.DOWNLOADING, {
          errorCode: '',
          errorMessage: ''
        });
        this._emitSnapshot(resumed, callbacks);
        return;
      } catch (err) {
        clearTimeout(timer);
        signal.removeEventListener('abort', onParent);
        if (err instanceof DloaderError && err.code === ERROR_CODES.URL_EXPIRED) throw err;
      }
    }
  }

  /**
   * Start a new HLS, DASH, or Split job on the durable segment store.
   * @param {SegmentJobStartSpec} spec
   * @param {SegmentEngineCallbacks} callbacks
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
      stopLiveCapture: false,
      limiter: new TokenBucketLimiter(spec.speedLimitBps || 0),
      speedMeter: new SpeedMeter(3000),
      inFlightBytes: new Map(),
      keyCryptoCache: new Map(),
      workerUrl: spec.mediabunnyWorkerUrl || '',
      lastActivityAt: Date.now(),
      backoffUntil: 0,
      throttleStreak: 0,
      activeLimit: Math.max(1, Math.min(MAX_SEGMENT_CONNECTIONS, spec.connections || DEFAULT_SEGMENT_CONNECTIONS))
    };
    this._runs.set(spec.jobId, runState);

    // Surface "probing" immediately so UI is not stuck on silent Starting… during plan build.
    try {
      callbacks.onProgress(spec.jobId, {
        progress: 0,
        status: 'downloading',
        state: 'downloading',
        speedBps: 0,
        eta: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        resumable: true,
        segmentsDone: 0,
        segmentsTotal: 0,
        connections: spec.connections || 0,
        speedLimitBps: spec.speedLimitBps || 0,
        error: 'Probing media server…'
      });
    } catch {
      // ignore
    }

    try {
      const existing = await this.store.loadOrRecoverJob(spec.jobId);
      if (!existing.record) {
        const { plan, totalSize, resumable } = await this._buildSegmentPlan(spec, runState.controller.signal);
        if (runState.canceled) return;

        // Check free space BEFORE starting (OPFS segments + assembled.out + final copy)
        const estimatedBytes = totalSize || spec.format?.sizeBytes || spec.format?.estimatedBytes || 0;
        if (estimatedBytes > 0) {
          await this.store.opfs.checkAvailableSpace(estimatedBytes * 2, { label: spec.filename });
        } else {
          await this.store.opfs.checkAvailableSpace(16 * 1024 * 1024, { label: spec.filename });
        }

        const connections = Math.max(1, Math.min(MAX_SEGMENT_CONNECTIONS, spec.connections || DEFAULT_SEGMENT_CONNECTIONS));
        const created = await this.store.createJob({
          id: spec.jobId,
          layout: 'segments',
          source: {
            url: spec.url,
            pageUrl: spec.pageUrl || '',
            headers: spec.headers || {},
            format: spec.format || {},
            params: {
              segmentPlan: plan,
              keyCache: {}
            }
          },
          totalSize,
          resumable,
          segmentCount: plan.segments.length,
          filename: spec.filename,
          title: spec.title || spec.filename,
          host: spec.host || '',
          ext: plan.preferredExt || spec.ext || 'mp4',
          protocol: spec.protocol,
          speedLimitBps: spec.speedLimitBps || 0,
          connections
        });

        // Align chunk filenames with planned track-prefixed filenames
        await this.store.journal.mutateJob(created.id, (cur) => {
          for (let i = 0; i < plan.segments.length; i++) {
            if (cur.chunks[i]) {
              cur.chunks[i].filename = plan.segments[i].filename;
            }
          }
          if (plan.isLive) {
            cur.errorMessage = 'Live stream: best-effort recording (pause or stop to save captured video)';
          }
          return cur;
        });
      }

      await this._executeFromJournal(spec.jobId, callbacks);
      if (runState.paused && !runState.canceled && !runState.stopLiveCapture) {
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
   * Resume an existing durable segment job from OPFS + IndexedDB without re-downloading finished segments.
   * @param {string} jobId
   * @param {SegmentEngineCallbacks} callbacks
   * @param {{
   *   newUrl?: string,
   *   newAudioUrl?: string,
   *   headers?: Record<string, string>,
   *   connections?: number,
   *   speedLimitBps?: number,
   *   workerUrl?: string,
   *   refreshPlan?: boolean
   * }} [opts]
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
          errorMessage: 'Cannot resume segment job: journal and staged files missing'
        });
        return;
      }

      if (loaded.record.state === JOB_STATES.DONE) {
        this._emitSnapshot(loaded.record, callbacks);
        return;
      }

      // Verify tail segments near crash/pause boundary before fetching remaining segments
      await this.store.verifyTail(jobId, { tailCount: 4 });

      if (opts.newUrl || opts.newAudioUrl || opts.headers || opts.connections || opts.speedLimitBps !== undefined) {
        await this.store.journal.mutateJob(jobId, (cur) => {
          if (opts.newUrl) {
            cur.source.url = opts.newUrl;
            if (cur.source.format) cur.source.format.url = opts.newUrl;
          }
          if (opts.newAudioUrl) {
            if (cur.source.format) cur.source.format.audioUrl = opts.newAudioUrl;
          }
          if (opts.headers) cur.source.headers = { ...(cur.source.headers || {}), ...opts.headers };
          if (opts.connections) cur.connections = Math.max(1, Math.min(MAX_SEGMENT_CONNECTIONS, opts.connections));
          if (opts.speedLimitBps !== undefined) cur.speedLimitBps = Math.max(0, opts.speedLimitBps);
          return cur;
        });
      }

      const refreshed = (await this.store.loadOrRecoverJob(jobId)).record;
      const runState = {
        controller: new AbortController(),
        paused: false,
        canceled: false,
        stopLiveCapture: false,
        limiter: new TokenBucketLimiter(refreshed?.speedLimitBps || 0),
        speedMeter: new SpeedMeter(3000),
        inFlightBytes: new Map(),
        keyCryptoCache: new Map(),
        workerUrl: opts.workerUrl || '',
        lastActivityAt: Date.now(),
        backoffUntil: 0,
        throttleStreak: 0,
        activeLimit: Math.max(1, Math.min(MAX_SEGMENT_CONNECTIONS, refreshed?.connections || DEFAULT_SEGMENT_CONNECTIONS))
      };
      this._runs.set(jobId, runState);

      try {
        // After URL refresh, rebuild playlist/segment URLs for pending segments only
        if (opts.refreshPlan || opts.newUrl) {
          await this._refreshPendingSegmentUrls(jobId, runState.controller.signal);
        }
        await this._executeFromJournal(jobId, callbacks);
        if (runState.paused && !runState.canceled && !runState.stopLiveCapture) {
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
   * Core crash-only execution loop shared by `startJob` and `resumeJob`.
   * @param {string} jobId
   * @param {SegmentEngineCallbacks} callbacks
   */
  /**
   * After a URL refresh: re-parse the manifest/split sources and update URLs for non-done segments
   * so finished OPFS segments are kept and only missing ones use the fresh links.
   * @param {string} jobId
   * @param {AbortSignal} signal
   */
  async _refreshPendingSegmentUrls(jobId, signal) {
    const loaded = await this.store.loadOrRecoverJob(jobId);
    const rec = loaded.record;
    if (!rec) return;

    const protocol = /** @type {'hls' | 'dash' | 'split'} */ (rec.protocol || 'hls');
    const spec = {
      jobId,
      url: rec.source.url,
      audioUrl: rec.source.format?.audioUrl || undefined,
      protocol,
      filename: rec.filename,
      title: rec.title,
      host: rec.host,
      ext: rec.ext,
      headers: rec.source.headers || {},
      format: rec.source.format || {},
      pageUrl: rec.source.pageUrl || '',
      connections: rec.connections,
      speedLimitBps: rec.speedLimitBps
    };

    const { plan: freshPlan } = await this._buildSegmentPlan(spec, signal);

    await this.store.journal.mutateJob(jobId, (cur) => {
      const oldPlan = /** @type {SegmentPlan | undefined} */ (cur.source?.params?.segmentPlan);
      if (!oldPlan || !Array.isArray(oldPlan.segments)) {
        cur.source.params = cur.source.params || {};
        cur.source.params.segmentPlan = freshPlan;
        return cur;
      }

      const n = Math.min(oldPlan.segments.length, freshPlan.segments.length, cur.chunks.length);
      for (let i = 0; i < n; i++) {
        const chunk = cur.chunks[i];
        if (!chunk || chunk.state === 'done') continue;
        const neu = freshPlan.segments[i];
        if (!neu) continue;
        oldPlan.segments[i].url = neu.url;
        oldPlan.segments[i].byteRange = neu.byteRange;
        oldPlan.segments[i].key = neu.key;
      }
      // Clear AES key cache: key URIs may have rotated with the new playlist
      cur.source.params.keyCache = {};
      cur.errorCode = '';
      cur.errorMessage = '';
      return cur;
    });
  }

  async _executeFromJournal(jobId, callbacks) {
    const run = this._runs.get(jobId);
    if (!run) return;

    let repairPasses = 0;

    while (!run.canceled && (!run.paused || run.stopLiveCapture)) {
      let rec = (await this.store.loadOrRecoverJob(jobId)).record;
      if (!rec) throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, 'Segment journal disappeared');

      if (run.lastActivityAt && Date.now() - run.lastActivityAt > CLOCK_GAP_MS) {
        // Sleep/wake gap: re-validate by probing the first pending segment host
        const plan = /** @type {SegmentPlan | undefined} */ (rec.source?.params?.segmentPlan);
        const pending = plan?.segments?.find((_, i) => rec.chunks[i]?.state !== 'done');
        const probeUrl = pending?.url || rec.source.url;
        try {
          const resp = await this._fetch(probeUrl, {
            method: 'HEAD',
            credentials: credentialsForUrl(probeUrl),
            signal: run.controller.signal
          });
          if (resp.status === 403 || resp.status === 410) {
            throw new DloaderError(ERROR_CODES.URL_EXPIRED, `URL expired after sleep/wake (HTTP ${resp.status})`);
          }
        } catch (err) {
          if (err instanceof DloaderError && err.code === ERROR_CODES.URL_EXPIRED) throw err;
          if (isNetworkFailure(err)) {
            await this._waitForNetworkRecovery(jobId, probeUrl, run.controller.signal, callbacks);
          } else {
            throw err;
          }
        }
      }
      run.lastActivityAt = Date.now();

      /** @type {SegmentPlan | undefined} */
      const plan = rec.source?.params?.segmentPlan;
      if (!plan || !Array.isArray(plan.segments) || plan.segments.length === 0) {
        throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, 'Segment plan missing from journal');
      }

      // Normalize any interrupted downloading/failed chunks back to pending
      const needsReset = rec.chunks.some((c) => c.state === 'downloading' || c.state === 'failed');
      if (needsReset) {
        rec = await this.store.journal.mutateJob(jobId, (cur) => {
          for (const c of cur.chunks) {
            if (c.state === 'downloading' || c.state === 'failed') c.state = 'pending';
          }
          return cur;
        });
      }

      const allDone = rec.chunks.length > 0 && rec.chunks.every((c) => c.state === 'done');

      if (!allDone && !run.stopLiveCapture) {
        if (rec.state !== JOB_STATES.DOWNLOADING) {
          rec = await this._transitionState(jobId, JOB_STATES.DOWNLOADING, {
            errorCode: '',
            errorMessage: plan.isLive
              ? 'Live stream: best-effort recording (pause or stop to save captured video)'
              : ''
          });
        }
        this._emitSnapshot(rec, callbacks);

        await this._runSegmentPool(jobId, callbacks);
        if (run.canceled || (run.paused && !run.stopLiveCapture)) return;

        // Live HLS best-effort capture loop: poll media playlist for newly published segments
        if (plan.isLive && plan.livePlaylistUrl && !run.stopLiveCapture) {
          const appended = await this._pollLivePlaylist(jobId, plan, run.controller.signal);
          if (appended === 'ended') {
            // Stream emitted #EXT-X-ENDLIST -> fall through to verification & assembly
          } else if (appended === 'more') {
            continue;
          } else if (run.stopLiveCapture) {
            // User stopped live capture -> finalize all downloaded segments cleanly
          } else {
            continue;
          }
        }
      }

      if (run.canceled || (run.paused && !run.stopLiveCapture)) return;

      rec = (await this.store.loadOrRecoverJob(jobId)).record;
      if (!rec) throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, 'Journal disappeared before segment verify');
      if (rec.state === JOB_STATES.DONE) {
        this._emitSnapshot(rec, callbacks);
        return;
      }

      // Full streaming CRC32 verification pass over all segments
      rec = await this._transitionState(jobId, JOB_STATES.VERIFYING);
      this._emitSnapshot(rec, callbacks);

      // For stopped live capture, trim any never-downloaded trailing pending segments before verifying
      if (run.stopLiveCapture) {
        rec = await this.store.journal.mutateJob(jobId, (cur) => {
          cur.chunks = cur.chunks.filter((c) => c.state === 'done');
          const curPlan = /** @type {SegmentPlan | undefined} */ (cur.source?.params?.segmentPlan);
          if (curPlan) {
            const doneIndices = new Set(cur.chunks.map((c) => c.index));
            curPlan.segments = curPlan.segments.filter((s) => doneIndices.has(s.index));
          }
          return cur;
        });
      }

      const vAll = await this.store.verifyAll(jobId, { readSliceBytes: 256 * 1024 });
      if (!vAll.ok) {
        if (repairPasses < 2 && (vAll.corruptIndices.length > 0 || vAll.missingIndices.length > 0)) {
          repairPasses++;
          continue;
        }
        throw new DloaderError(
          ERROR_CODES.STORAGE_CORRUPT,
          `Segment verification failed: ${vAll.corruptIndices.length} corrupt, ${vAll.missingIndices.length} missing`
        );
      }

      // Constant-RAM streaming OPFS assembly / MediaBunny muxing
      rec = await this._transitionState(jobId, JOB_STATES.ASSEMBLING);
      this._emitSnapshot(rec, callbacks);

      const finalPlan = /** @type {SegmentPlan} */ (rec.source.params.segmentPlan);
      /** @type {Array<{ filename: string, length: number }>} */
      const videoSegments = [];
      /** @type {Array<{ filename: string, length: number }>} */
      const audioSegments = [];

      const chunkByIdx = new Map(rec.chunks.map((c) => [c.index, c]));
      let missingSegments = 0;
      let stagedBytesTotal = 0;
      for (const seg of finalPlan.segments) {
        const ch = chunkByIdx.get(seg.index);
        if (!ch || ch.state !== 'done' || ch.length <= 0) {
          missingSegments++;
          continue;
        }
        stagedBytesTotal += ch.length;
        const ref = { filename: ch.filename || seg.filename, length: ch.length };
        if (seg.track === 'audio') {
          audioSegments.push(ref);
        } else {
          videoSegments.push(ref);
        }
      }

      if (missingSegments > 0) {
        throw new DloaderError(
          ERROR_CODES.STORAGE_CORRUPT,
          `Segment count verification failed: ${missingSegments} of ${finalPlan.segments.length} planned segments missing before assembly`
        );
      }

      // Check free space before creating assembled.out (staging copy + final Downloads copy)
      await this.store.opfs.checkAvailableSpace(stagedBytesTotal, { label: `assembling ${rec.filename}` });

      const assembled = await assembleSegmentJob({
        opfs: this.store.opfs,
        jobId,
        filename: rec.filename,
        videoSegments,
        audioSegments,
        isFmp4: finalPlan.isFmp4,
        preferredExt: finalPlan.preferredExt || rec.ext || 'mp4',
        workerUrl: run.workerUrl,
        verifyMedia: this._verifyMedia,
        expectedVideo: videoSegments.length > 0,
        expectedAudio: audioSegments.length > 0,
        expectedDurationSec: finalPlan.isLive ? null : (finalPlan.expectedDurationSec || null)
      });

      if (assembled.finalFilename !== rec.filename || assembled.fallbackWarning) {
        rec = await this.store.journal.mutateJob(jobId, (cur) => {
          cur.filename = assembled.finalFilename;
          cur.source.params = cur.source.params || {};
          cur.source.params.assembledSizeBytes = assembled.sizeBytes;
          if (assembled.fallbackWarning) {
            cur.errorMessage = assembled.fallbackWarning;
          }
          return cur;
        });
      }

      const stagedFile = await this.store.opfs.getStagedFile(jobId, ASSEMBLED_OUTPUT_FILENAME);
      await this.store.opfs.checkAvailableSpace(stagedFile.size, { label: `final copy of ${assembled.finalFilename}` });

      // Transition to handoff and hand off disk-backed OPFS File (zero RAM copy)
      rec = await this._transitionState(jobId, JOB_STATES.HANDOFF);
      this._emitSnapshot(rec, callbacks);

      await callbacks.onReadyForHandoff(jobId, {
        file: stagedFile,
        filename: assembled.finalFilename,
        sizeBytes: stagedFile.size,
        expectedSize: assembled.sizeBytes,
        fallbackWarning: assembled.fallbackWarning
      });
      return;
    }
  }

  /**
   * Poll a live HLS playlist once for new segments and append them to the journal.
   * @param {string} jobId
   * @param {SegmentPlan} plan
   * @param {AbortSignal} signal
   * @returns {Promise<'ended' | 'more' | 'idle'>}
   */
  async _pollLivePlaylist(jobId, plan, signal) {
    const run = this._runs.get(jobId);
    if (!run || !plan.livePlaylistUrl) return 'ended';

    const delayMs = Math.max(1500, Math.round((plan.targetDuration || 4) * 500));
    try {
      await abortableSleep(delayMs, signal);
    } catch {
      return 'idle';
    }
    if (run.canceled || run.stopLiveCapture) return 'idle';

    const text = await this._fetchTextWithRetry(plan.livePlaylistUrl, signal);
    const parsed = parseHlsManifest(text, plan.livePlaylistUrl);
    assertNotDrm(parsed);

    const seenKeys = new Set(plan.segments.map((s) => `${s.sequence}:${s.url}`));
    const fresh = parsed.segments.filter((s) => !seenKeys.has(`${s.sequence}:${s.url}`));

    if (fresh.length > 0) {
      await this.store.journal.mutateJob(jobId, (cur) => {
        const curPlan = /** @type {SegmentPlan} */ (cur.source.params.segmentPlan);
        const now = Date.now();
        for (const seg of fresh) {
          const idx = cur.chunks.length;
          const fname = segmentFilename(idx, 'seg');
          curPlan.segments.push({
            index: idx,
            track: 'video',
            isInit: false,
            url: seg.url,
            byteRange: seg.byteRange,
            key: seg.key ? { method: seg.key.method, uri: seg.key.uri, iv: seg.key.iv } : null,
            sequence: seg.sequence,
            discontinuitySeq: seg.discontinuitySeq,
            duration: seg.duration,
            filename: fname
          });
          cur.chunks.push({
            index: idx,
            offset: 0,
            length: 0,
            state: 'pending',
            attempts: 0,
            crc32: null,
            filename: fname,
            updatedAt: now
          });
        }
        return cur;
      });
      return 'more';
    }

    if (!parsed.isLive) return 'ended';
    return 'idle';
  }

  /**
   * Run parallel worker pool to fetch, optionally decrypt/sanitize, and durably commit all pending segments.
   * @param {string} jobId
   * @param {SegmentEngineCallbacks} callbacks
   */
  async _runSegmentPool(jobId, callbacks) {
    const run = this._runs.get(jobId);
    if (!run) return;

    const rec = (await this.store.loadOrRecoverJob(jobId)).record;
    if (!rec) throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, 'Missing segment journal');

    /** @type {SegmentPlan} */
    const plan = rec.source.params.segmentPlan;
    const planByIndex = new Map(plan.segments.map((s) => [s.index, s]));

    const pendingQueue = rec.chunks
      .filter((c) => c.state !== 'done')
      .map((c) => c.index);

    if (pendingQueue.length === 0) return;

    const poolAc = new AbortController();
    const onRunAbort = () => poolAc.abort();
    run.controller.signal.addEventListener('abort', onRunAbort, { once: true });

    /** @type {unknown} */
    let fatalError = null;
    /** @type {Promise<void> | null} */
    let networkWaitPromise = null;

    const workerCount = Math.max(1, Math.min(rec.connections || DEFAULT_SEGMENT_CONNECTIONS, pendingQueue.length, MAX_SEGMENT_CONNECTIONS));
    run.activeLimit = workerCount;

    const worker = async (workerIdx) => {
      while (!poolAc.signal.aborted && !fatalError) {
        if (workerIdx >= run.activeLimit) return;
        if (networkWaitPromise) {
          await networkWaitPromise;
          continue;
        }
        const segIdx = pendingQueue.shift();
        if (segIdx === undefined) return;

        const segSpec = planByIndex.get(segIdx);
        if (!segSpec) continue;

        let attempt = 0;
        let throttleWaits = 0;

        while (!poolAc.signal.aborted && !fatalError) {
          if (networkWaitPromise) {
            await networkWaitPromise;
            continue;
          }
          const sharedWait = run.backoffUntil - Date.now();
          if (sharedWait > 0) {
            await abortableSleep(sharedWait, poolAc.signal).catch(() => {});
            continue;
          }

          try {
            let bytes = await this._fetchBinary(
              jobId,
              segIdx,
              segSpec.url,
              segSpec.byteRange,
              poolAc.signal,
              callbacks
            );
            if (poolAc.signal.aborted) return;
            run.throttleStreak = 0;

            // Decrypt HLS AES-128-CBC if segment has a key
            if (segSpec.key && segSpec.key.method === 'AES-128' && segSpec.key.uri) {
              const keyCrypto = await this._getAes128Key(jobId, segSpec.key.uri, poolAc.signal, callbacks);
              const iv = parseHlsIv(segSpec.key.iv, segSpec.sequence);
              const cipherCopy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
              cipherCopy.set(bytes);
              const plainBuf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, keyCrypto, cipherCopy);
              bytes = new Uint8Array(plainBuf);
            }

            // Sanitize disguised MPEG-TS segments (never touch fMP4 init/media segments)
            if (plan.protocol === 'hls' && !plan.isFmp4 && !segSpec.isInit) {
              bytes = sanitizeTsSegment(bytes);
            }

            if (segIdx % 8 === 0) {
              await this.store.opfs.checkAvailableSpace(Math.max(bytes.byteLength * 2, 4 * 1024 * 1024), {
                label: rec.filename
              });
            }

            const committed = await this.store.commitChunk(jobId, segIdx, bytes, {
              segmentName: segSpec.filename
            });
            this._emitSnapshot(committed, callbacks);
            break;
          } catch (err) {
            if (run.paused || run.canceled || poolAc.signal.aborted) return;

            if (
              err instanceof DloaderError &&
              (err.code === ERROR_CODES.URL_EXPIRED ||
                err.code === ERROR_CODES.DRM_PROTECTED ||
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

            const isOffline = (typeof navigator !== 'undefined' && navigator.onLine === false) || isNetworkFailure(err);
            attempt++;

            if (isOffline && attempt >= 2) {
              if (!networkWaitPromise) {
                networkWaitPromise = this._waitForNetworkRecovery(jobId, segSpec.url, run.controller.signal, callbacks)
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

            if (attempt >= this._maxSegmentRetries) {
              fatalError = err instanceof DloaderError
                ? err
                : new DloaderError(
                    ERROR_CODES.HTTP_ERROR,
                    `Segment ${segIdx} failed after ${attempt} attempts: ${/** @type {any} */ (err)?.message || err}`
                  );
              poolAc.abort();
              return;
            }

            const backoff = Math.min(8000, 350 * (2 ** (attempt - 1)) + Math.floor(Math.random() * 200));
            await abortableSleep(backoff, poolAc.signal).catch(() => {});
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
  }

  /**
   * Pause a running segment job cleanly (or stop+finalize a best-effort live HLS capture).
   * @param {string} jobId
   * @param {SegmentEngineCallbacks} callbacks
   */
  async pauseJob(jobId, callbacks) {
    const run = this._runs.get(jobId);
    if (run) {
      const loaded = await this.store.loadOrRecoverJob(jobId);
      const isLive = Boolean(loaded.record?.source?.params?.segmentPlan?.isLive);
      if (isLive) {
        // Honest best-effort live capture: pausing stops recording and saves all captured segments cleanly
        run.stopLiveCapture = true;
        run.controller.abort();
        return;
      }
      run.paused = true;
      run.controller.abort();
      return;
    }

    const loaded = await this.store.loadOrRecoverJob(jobId);
    if (loaded.record && loaded.record.state !== JOB_STATES.DONE && loaded.record.state !== JOB_STATES.PAUSED) {
      const paused = await this._transitionState(jobId, JOB_STATES.PAUSED);
      this._emitSnapshot(paused, callbacks);
    }
  }

  /**
   * Cancel a segment job and remove all staged OPFS files & journal entries.
   * @param {string} jobId
   */
  async cancelJob(jobId) {
    const run = this._runs.get(jobId);
    if (run) {
      run.canceled = true;
      run.controller.abort();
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
    const n = Math.max(1, Math.min(8, Math.round(Number(connections) || 4)));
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
   * Called ONLY after `chrome.downloads` confirms `state === 'complete'` and matching size.
   * Transitions journal to `done` and deletes staged OPFS files.
   * @param {string} jobId
   * @param {number} [finalSizeBytes]
   */
  async confirmHandoffComplete(jobId, finalSizeBytes = 0) {
    try {
      await this.store.journal.mutateJob(jobId, (cur) => {
        if (cur.state !== JOB_STATES.DONE) {
          assertTransition(cur.state, JOB_STATES.DONE);
          cur.state = JOB_STATES.DONE;
        }
        cur.completedAt = Date.now();
        cur.errorCode = '';
        if (finalSizeBytes > 0) cur.totalSize = finalSizeBytes;
        return cur;
      });
    } catch {
      // ignore if already removed
    }
    await this.store.cleanupStaging(jobId);
  }

  /**
   * Called when browser handoff fails or final file is missing/wrong size.
   * Preserves all OPFS staged data so user can retry without re-downloading.
   * @param {string} jobId
   * @param {string} reason
   */
  async markHandoffFailed(jobId, reason) {
    try {
      await this._transitionState(jobId, JOB_STATES.FAILED, {
        errorCode: ERROR_CODES.HANDOFF_FAILED,
        errorMessage: reason || 'Browser handoff failed (staged segments preserved)'
      });
    } catch {
      // ignore
    }
  }

  /**
   * Map errors to typed journal state (`needs_refresh` vs `failed`) and notify UI.
   * @param {string} jobId
   * @param {unknown} err
   * @param {SegmentEngineCallbacks} callbacks
   */
  async _handleRunError(jobId, err, callbacks) {
    const run = this._runs.get(jobId);
    if (run?.canceled) return;
    if (run?.paused && !run?.stopLiveCapture) return;

    const dErr = err instanceof DloaderError
      ? err
      : new DloaderError(
          isNetworkFailure(err) ? ERROR_CODES.NETWORK_OFFLINE : ERROR_CODES.HTTP_ERROR,
          /** @type {any} */ (err)?.message || String(err)
        );

    const targetState = dErr.code === ERROR_CODES.URL_EXPIRED
      ? JOB_STATES.NEEDS_REFRESH
      : JOB_STATES.FAILED;

    try {
      const updated = await this._transitionState(jobId, targetState, {
        errorCode: dErr.code,
        errorMessage: dErr.message
      });
      this._emitSnapshot(updated, callbacks);
    } catch {
      // Job may have failed before journal creation (e.g. DRM refusal on manifest fetch)
    }

    await callbacks.onError(jobId, {
      state: targetState,
      errorCode: dErr.code,
      errorMessage: dErr.message
    });
  }
}
