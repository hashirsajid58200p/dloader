// @ts-check
// URL refresh: re-obtain a fresh media URL from a persisted SourceDescriptor, compare validators,
// and never silently restart when the server file has changed.

import { DloaderError, ERROR_CODES } from '../shared/errors.js';
import {
  buildSourceDescriptor,
  compareValidators,
  matchFormatSelection,
  parseSignedUrlParts,
  sanitizeFormatForPersistence,
  sanitizeHeadersForPersistence
} from '../shared/source-descriptor.js';
import { extractYoutubeVideoId, fetchFullYoutubeMedia } from './youtube.js';

export { compareValidators } from '../shared/source-descriptor.js';

/**
 * @typedef {Object} RefreshResult
 * @property {boolean} ok
 * @property {boolean} sameFile
 * @property {boolean} restartRequired
 * @property {string} [newUrl]
 * @property {string} [newAudioUrl]
 * @property {Record<string, string>} [headers]
 * @property {Record<string, any>} [format]
 * @property {import('../shared/source-descriptor.js').SourceDescriptor} [descriptor]
 * @property {{ contentLength: number | null, etag: string, lastModified: string }} [validators]
 * @property {string} [errorCode]
 * @property {string} [errorMessage]
 */

/**
 * Probe a URL for validators (size / ETag / Last-Modified) without downloading the body.
 * Uses credentials: 'include' so browser cookies are attached without reading them into JS.
 * @param {string} url
 * @param {Record<string, string>} [headers]
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ contentLength: number | null, etag: string, lastModified: string, status: number }>}
 */
export async function probeValidators(url, headers = {}, signal) {
  const reqHeaders = { ...(headers || {}) };
  const creds = !(typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__) && String(url || '').includes('googlevideo.com')
    ? 'omit'
    : 'include';
  // Prefer a tiny ranged GET so CDNs that ignore or reject HEAD still return validators
  try {
    const head = await fetch(url, {
      method: 'HEAD',
      credentials: creds,
      headers: reqHeaders,
      signal
    });
    if (head.status === 410) {
      throw new DloaderError(ERROR_CODES.URL_EXPIRED, `Probe got HTTP ${head.status}`, {
        details: { status: head.status }
      });
    }
    if (head.ok || head.status === 206) {
      return validatorsFromResponse(head);
    }
  } catch (err) {
    if (err instanceof DloaderError) throw err;
    // fall through to ranged GET
  }

  const getResp = await fetch(url, {
    method: 'GET',
    credentials: creds,
    headers: { ...reqHeaders, Range: 'bytes=0-0' },
    signal
  });
  if (getResp.status === 403 || getResp.status === 410) {
    throw new DloaderError(ERROR_CODES.URL_EXPIRED, `Probe got HTTP ${getResp.status}`, {
      details: { status: getResp.status }
    });
  }
  // Drain tiny body so the connection can close cleanly
  try {
    await getResp.arrayBuffer();
  } catch {
    // ignore
  }
  return validatorsFromResponse(getResp);
}

/**
 * @param {Response} resp
 */
function validatorsFromResponse(resp) {
  const etag = (resp.headers.get('etag') || '').trim();
  const lastModified = (resp.headers.get('last-modified') || '').trim();
  let contentLength = null;
  const cr = resp.headers.get('content-range') || '';
  const crMatch = /\/(\d+)\s*$/.exec(cr);
  if (crMatch) {
    contentLength = Number(crMatch[1]) || null;
  } else {
    const cl = resp.headers.get('content-length');
    if (cl && resp.status !== 206) contentLength = Number(cl) || null;
  }
  return { contentLength, etag, lastModified, status: resp.status };
}

/**
 * Re-sign a testserver-style expiring URL via `/__control/sign`, or rebuild from path + fresh TTL.
 * @param {string} url
 * @param {number} [ttlMs]
 * @returns {Promise<string | null>}
 */
export async function resignSignedUrl(url, ttlMs = 60000) {
  const parts = parseSignedUrlParts(url);
  if (!parts) return null;
  try {
    const resp = await fetch(`${parts.origin}/__control/sign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: parts.pathname, ttlMs })
    });
    if (!resp.ok) return null;
    const json = await resp.json();
    if (json?.query) return `${parts.origin}${parts.pathname}?${json.query}`;
    if (json?.token && json?.exp) {
      return `${parts.origin}${parts.pathname}?token=${json.token}&exp=${json.exp}`;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Refresh a job's download URL from its source descriptor.
 * @param {any} job  chrome.storage job record
 * @param {{
 *   previousValidators?: { contentLength?: number | null, etag?: string, lastModified?: string } | null,
 *   fetchYoutube?: (videoId: string) => Promise<any>,
 *   getTabMedia?: (tabId: number) => Promise<any[]>,
 *   signal?: AbortSignal
 * }} [opts]
 * @returns {Promise<RefreshResult>}
 */
export async function refreshJobUrl(job, opts = {}) {
  const descriptor = job?.sourceDescriptor
    || buildSourceDescriptor({
      media: job?.media || {},
      format: job?.format || {},
      pageUrl: job?.sourceUrl || job?.pageUrl || ''
    });

  const fetchYoutube = !(typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__)
    ? (opts.fetchYoutube || ((videoId) => fetchFullYoutubeMedia(videoId)))
    : null;
  const headers = sanitizeHeadersForPersistence(descriptor.headers || job?.headers || {});

  try {
    let newUrl = '';
    let newAudioUrl = '';
    /** @type {Record<string, any> | null} */
    let format = null;
    /** @type {Record<string, string>} */
    let nextHeaders = { ...headers };

    const extractor = descriptor.extractor || 'direct';
    const videoId = !(typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__)
      ? (descriptor.params?.videoId || extractYoutubeVideoId(descriptor.pageUrl || '') || extractYoutubeVideoId(descriptor.url || ''))
      : null;

    if (!(typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__) && (extractor === 'youtube' || videoId)) {
      if (!videoId) {
        return failRefresh(ERROR_CODES.URL_EXPIRED, 'Link expired — Open the video page to continue');
      }
      const media = await fetchYoutube(videoId);
      if (!media?.formats?.length) {
        return failRefresh(ERROR_CODES.URL_EXPIRED, 'Link expired — Open the video page to continue');
      }
      format = matchFormatSelection(media.formats, descriptor.formatSelection || {});
      if (!format?.url) {
        return failRefresh(ERROR_CODES.URL_EXPIRED, 'Link expired — Open the video page to continue');
      }
      newUrl = format.url;
      newAudioUrl = format.audioUrl || '';
      nextHeaders = sanitizeHeadersForPersistence({ ...nextHeaders, ...(media.headers || {}) });
    } else if (extractor === 'signed_direct' || parseSignedUrlParts(descriptor.url || job?.format?.url || '')) {
      const oldUrl = descriptor.url || job?.format?.url || '';
      const resigned = await resignSignedUrl(oldUrl);
      if (!resigned) {
        return failRefresh(
          ERROR_CODES.URL_EXPIRED,
          'Link expired — Open the video page to continue'
        );
      }
      newUrl = resigned;
      format = sanitizeFormatForPersistence({ ...(job.format || descriptor.format || {}), url: newUrl });
    } else if (
      (extractor === 'sniffer' || extractor === 'hls' || extractor === 'dash' || extractor === 'split')
      && opts.getTabMedia
      && descriptor.params?.tabId != null
    ) {
      const tabMedia = await opts.getTabMedia(Number(descriptor.params.tabId));
      const media = pickTabMedia(tabMedia, descriptor);
      if (!media?.formats?.length) {
        // Fall through to same-URL probe (may still be valid with fresh cookies; 403/410 will ask user to open page)
        newUrl = descriptor.url || job?.format?.url || '';
        newAudioUrl = descriptor.audioUrl || job?.format?.audioUrl || '';
        format = sanitizeFormatForPersistence(job.format || descriptor.format || { url: newUrl });
      } else {
        format = matchFormatSelection(media.formats, descriptor.formatSelection || {});
        if (!format?.url) {
          return failRefresh(ERROR_CODES.URL_EXPIRED, 'Link expired — Open the video page to continue');
        }
        newUrl = format.url;
        newAudioUrl = format.audioUrl || '';
        nextHeaders = sanitizeHeadersForPersistence({ ...nextHeaders, ...(media.headers || {}) });
      }
    } else {
      // Direct / HLS / DASH without live tab: keep URL, rely on credentials: 'include' + DNR headers
      newUrl = descriptor.url || job?.format?.url || '';
      newAudioUrl = descriptor.audioUrl || job?.format?.audioUrl || '';
      // If still signed, try resign
      if (parseSignedUrlParts(newUrl)) {
        const resigned = await resignSignedUrl(newUrl);
        if (resigned) newUrl = resigned;
      }
      format = sanitizeFormatForPersistence({
        ...(job.format || descriptor.format || {}),
        url: newUrl,
        audioUrl: newAudioUrl || null
      });
    }

    if (!newUrl) {
      return failRefresh(ERROR_CODES.URL_EXPIRED, 'Link expired — Open the video page to continue');
    }

    // Validator compare for direct/split files (continue only if size and validators match)
    const protocol = format?.protocol || descriptor.formatSelection?.protocol || job?.protocol || 'direct';
    /** @type {RefreshResult['validators']} */
    let validators = { contentLength: null, etag: '', lastModified: '' };
    let sameFile = true;
    let restartRequired = false;
    let changeReason = '';

    if (protocol === 'direct' || protocol === 'split') {
      try {
        const probed = await probeValidators(newUrl, nextHeaders, opts.signal);
        validators = {
          contentLength: probed.contentLength,
          etag: probed.etag,
          lastModified: probed.lastModified
        };
        const cmp = compareValidators(opts.previousValidators || job?.validators || null, validators);
        sameFile = cmp.sameFile;
        changeReason = cmp.reason;
        if (!sameFile) restartRequired = true;
      } catch (err) {
        if (err instanceof DloaderError && err.code === ERROR_CODES.URL_EXPIRED) {
          return failRefresh(ERROR_CODES.URL_EXPIRED, 'Link expired — Open the video page to continue');
        }
        // Probe failure is non-fatal for exotic hosts — continue with new URL
      }
    }

    const nextDescriptor = {
      ...descriptor,
      url: newUrl,
      audioUrl: newAudioUrl || undefined,
      headers: nextHeaders,
      format: format || descriptor.format,
      formatSelection: descriptor.formatSelection
    };

    if (restartRequired) {
      return {
        ok: true,
        sameFile: false,
        restartRequired: true,
        newUrl,
        newAudioUrl: newAudioUrl || undefined,
        headers: nextHeaders,
        format: format || undefined,
        descriptor: nextDescriptor,
        validators,
        errorCode: ERROR_CODES.VALIDATOR_CHANGED,
        errorMessage: changeReason || 'Server file changed after URL refresh — restart required'
      };
    }

    return {
      ok: true,
      sameFile: true,
      restartRequired: false,
      newUrl,
      newAudioUrl: newAudioUrl || undefined,
      headers: nextHeaders,
      format: format || undefined,
      descriptor: nextDescriptor,
      validators
    };
  } catch (err) {
    const code = err instanceof DloaderError ? err.code : ERROR_CODES.EXTRACTOR_FAILED;
    const message = err instanceof Error ? err.message : String(err);
    return failRefresh(code, message);
  }
}

/**
 * @param {any[]} tabMedia
 * @param {import('../shared/source-descriptor.js').SourceDescriptor} descriptor
 */
function pickTabMedia(tabMedia, descriptor) {
  if (!Array.isArray(tabMedia) || tabMedia.length === 0) return null;
  const dedup = descriptor.params?.dedupKey;
  if (dedup) {
    const hit = tabMedia.find((m) => m?.dedupKey === dedup);
    if (hit) return hit;
  }
  const pageUrl = descriptor.pageUrl || '';
  if (pageUrl) {
    const hit = tabMedia.find((m) => m?.sourceUrl === pageUrl);
    if (hit) return hit;
  }
  return tabMedia[0] || null;
}

/**
 * @param {string} errorCode
 * @param {string} errorMessage
 * @returns {RefreshResult}
 */
function failRefresh(errorCode, errorMessage) {
  return {
    ok: false,
    sameFile: false,
    restartRequired: false,
    errorCode,
    errorMessage
  };
}
