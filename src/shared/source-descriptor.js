// @ts-check
// Source descriptors: everything needed to re-obtain a fresh download URL after expiry,
// without persisting cookie values. Cookies are re-obtained at resume via credentials: 'include'.

/**
 * Header names safe to persist on disk (never cookies / authorization).
 * @type {ReadonlySet<string>}
 */
const SAFE_HEADER_NAMES = new Set([
  'referer',
  'origin',
  'user-agent',
  'accept',
  'accept-language'
]);

/**
 * Lightweight YouTube video-id extractor (kept local so this module stays dependency-free).
 * @param {string} rawUrl
 * @returns {string | null}
 */
function extractYoutubeVideoId(rawUrl) {
  if (typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__) return null;
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    if (!u.hostname.includes('youtube.com') && !u.hostname.includes('youtu.be')) return null;
    if (u.hostname.includes('youtu.be')) {
      return u.pathname.replace(/^\//, '').split('/')[0] || null;
    }
    if (u.pathname.startsWith('/watch')) return u.searchParams.get('v') || null;
    if (u.pathname.startsWith('/shorts/')) return u.pathname.split('/')[2] || null;
    if (u.pathname.startsWith('/embed/')) return u.pathname.split('/')[2] || null;
    return null;
  } catch {
    return null;
  }
}

/**
 * @typedef {Object} FormatSelection
 * @property {string} [label]
 * @property {string} [protocol]
 * @property {string} [ext]
 * @property {number} [height]
 * @property {boolean} [hasVideo]
 * @property {boolean} [hasAudio]
 * @property {number} [bandwidth]
 * @property {string} [itag]
 * @property {string} [quality]
 */

/**
 * @typedef {Object} SourceDescriptor
 * @property {string} url
 * @property {string} [audioUrl]
 * @property {string} [pageUrl]
 * @property {string} [extractor]  youtube | sniffer | signed_direct | direct | hls | dash | split
 * @property {Record<string, any>} [params]
 * @property {Record<string, string>} [headers]
 * @property {FormatSelection} [formatSelection]
 * @property {Record<string, any>} [format]
 */

/**
 * Strip Cookie / Authorization and any other unsafe headers.
 * @param {Record<string, string> | null | undefined} headers
 * @returns {Record<string, string>}
 */
export function sanitizeHeadersForPersistence(headers) {
  /** @type {Record<string, string>} */
  const out = {};
  if (!headers || typeof headers !== 'object') return out;
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    if (typeof rawVal !== 'string' || !rawVal) continue;
    const key = String(rawKey || '').toLowerCase().trim();
    if (!key || !SAFE_HEADER_NAMES.has(key)) continue;
    if (key === 'cookie' || key === 'authorization' || key === 'set-cookie') continue;
    out[key] = rawVal;
  }
  return out;
}

/**
 * Detect a signed/expiring URL that uses `token` + `exp` query params (testserver & many CDNs).
 * @param {string} url
 * @returns {{ pathname: string, origin: string } | null}
 */
export function parseSignedUrlParts(url) {
  try {
    const u = new URL(url);
    if (!u.searchParams.has('token') || !u.searchParams.has('exp')) return null;
    return { pathname: u.pathname, origin: u.origin };
  } catch {
    return null;
  }
}

/**
 * Build a FormatSelection fingerprint used to re-pick the same quality after re-extraction.
 * @param {Record<string, any> | null | undefined} format
 * @returns {FormatSelection}
 */
export function buildFormatSelection(format) {
  if (!format || typeof format !== 'object') return {};
  return {
    label: typeof format.label === 'string' ? format.label : undefined,
    protocol: typeof format.protocol === 'string' ? format.protocol : undefined,
    ext: typeof format.ext === 'string' ? format.ext : undefined,
    height: Number(format.height) || undefined,
    hasVideo: format.hasVideo !== undefined ? Boolean(format.hasVideo) : undefined,
    hasAudio: format.hasAudio !== undefined ? Boolean(format.hasAudio) : undefined,
    bandwidth: Number(format.bandwidth) || undefined,
    itag: format.itag != null ? String(format.itag) : undefined,
    quality: typeof format.quality === 'string' ? format.quality : undefined
  };
}

/**
 * Score how well a candidate format matches a saved selection (higher = better).
 * @param {Record<string, any>} candidate
 * @param {FormatSelection} selection
 * @returns {number}
 */
export function scoreFormatMatch(candidate, selection) {
  if (!candidate || !selection) return 0;
  let score = 0;
  if (selection.itag && String(candidate.itag || '') === selection.itag) score += 1000;
  if (selection.protocol && candidate.protocol === selection.protocol) score += 50;
  if (selection.ext && candidate.ext === selection.ext) score += 20;
  if (selection.height != null && Number(candidate.height) === selection.height) score += 80;
  if (selection.hasVideo !== undefined && Boolean(candidate.hasVideo) === selection.hasVideo) score += 15;
  if (selection.hasAudio !== undefined && Boolean(candidate.hasAudio) === selection.hasAudio) score += 15;
  if (selection.label && candidate.label === selection.label) score += 40;
  if (selection.quality && candidate.quality === selection.quality) score += 25;
  if (selection.bandwidth != null && Number(candidate.bandwidth) === selection.bandwidth) score += 10;
  return score;
}

/**
 * Pick the best matching format from a re-extracted media item.
 * @param {Array<Record<string, any>>} formats
 * @param {FormatSelection} selection
 * @returns {Record<string, any> | null}
 */
export function matchFormatSelection(formats, selection) {
  if (!Array.isArray(formats) || formats.length === 0) return null;
  let best = null;
  let bestScore = 0;
  for (const f of formats) {
    const s = scoreFormatMatch(f, selection || {});
    if (s > bestScore) {
      bestScore = s;
      best = f;
    }
  }
  // Require a minimum signal so we do not silently pick an unrelated stream
  if (bestScore < 50) return formats[0] || null;
  return best;
}

/**
 * Infer extractor name from media / URL context.
 * @param {{ media?: any, format?: any, pageUrl?: string, url?: string }} input
 * @returns {string}
 */
export function inferExtractor(input) {
  const pageUrl = input.pageUrl || input.media?.sourceUrl || '';
  const url = input.url || input.format?.url || '';
  if (!(typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__)) {
    const host = String(input.media?.host || '').toLowerCase();
    if (host.includes('youtube') || extractYoutubeVideoId(pageUrl) || extractYoutubeVideoId(url)) {
      return 'youtube';
    }
  }
  if (parseSignedUrlParts(url)) return 'signed_direct';
  const protocol = String(input.format?.protocol || input.media?.protocol || 'direct');
  if (protocol === 'hls' || protocol === 'dash' || protocol === 'split') return protocol;
  if (input.media?.dedupKey || input.media?.formats) return 'sniffer';
  return 'direct';
}

/**
 * Build a persistable source descriptor for a new download job.
 * Never includes cookie values.
 * @param {{
 *   media: any,
 *   format: any,
 *   pageUrl?: string,
 *   tabId?: number | null
 * }} input
 * @returns {SourceDescriptor}
 */
export function buildSourceDescriptor(input) {
  const media = input.media || {};
  const format = input.format || {};
  const pageUrl = input.pageUrl || media.sourceUrl || media.pageUrl || '';
  const url = format.url || media.sourceUrl || '';
  const audioUrl = format.audioUrl || undefined;
  const extractor = inferExtractor({ media, format, pageUrl, url });
  const ytId = extractYoutubeVideoId(pageUrl) || extractYoutubeVideoId(url) || media.videoId || null;
  const signed = parseSignedUrlParts(url);

  /** @type {Record<string, any>} */
  const params = {
    tabId: input.tabId != null ? input.tabId : undefined,
    dedupKey: media.dedupKey || undefined,
    manifestUrl: protocolIsManifest(format.protocol) ? url : undefined,
    signedPath: signed?.pathname || undefined,
    signedOrigin: signed?.origin || undefined
  };
  if (ytId) {
    params.videoId = ytId;
  }

  return {
    url,
    audioUrl,
    pageUrl,
    extractor,
    params,
    headers: sanitizeHeadersForPersistence(media.headers || format.headers || {}),
    formatSelection: buildFormatSelection(format),
    // Persist a cookie-stripped copy of format (urls + selection fields only)
    format: sanitizeFormatForPersistence(format)
  };
}

/**
 * @param {string | undefined} protocol
 * @returns {boolean}
 */
function protocolIsManifest(protocol) {
  return protocol === 'hls' || protocol === 'dash';
}

/**
 * Persist format fields needed for resume/refresh without cookies or huge blobs.
 * @param {Record<string, any>} format
 * @returns {Record<string, any>}
 */
export function sanitizeFormatForPersistence(format) {
  if (!format || typeof format !== 'object') return {};
  return {
    id: format.id,
    url: format.url,
    audioUrl: format.audioUrl || null,
    height: format.height || 0,
    bandwidth: format.bandwidth || 0,
    codec: format.codec || '',
    tier: format.tier || '',
    label: format.label || '',
    ext: format.ext || 'mp4',
    protocol: format.protocol || 'direct',
    hasVideo: format.hasVideo !== false,
    hasAudio: format.hasAudio !== false,
    sizeBytes: format.sizeBytes || 0,
    itag: format.itag != null ? format.itag : undefined,
    quality: format.quality || undefined
  };
}

/**
 * Merge a descriptor onto a chrome.storage job record fields.
 * @param {SourceDescriptor} descriptor
 * @returns {{ sourceDescriptor: SourceDescriptor, headers: Record<string, string>, sourceUrl: string }}
 */
export function jobFieldsFromDescriptor(descriptor) {
  return {
    sourceDescriptor: descriptor,
    headers: sanitizeHeadersForPersistence(descriptor.headers),
    sourceUrl: descriptor.pageUrl || descriptor.url || ''
  };
}

/**
 * @param {string} etag
 */
function normalizeEtag(etag) {
  return etag.replace(/^W\//i, '').replace(/"/g, '').trim();
}

/**
 * Compare previously stored validators with a fresh probe.
 * @param {{ contentLength?: number | null, etag?: string, lastModified?: string } | null | undefined} previous
 * @param {{ contentLength?: number | null, etag?: string, lastModified?: string }} next
 * @returns {{ sameFile: boolean, reason: string }}
 */
export function compareValidators(previous, next) {
  if (!previous) return { sameFile: true, reason: '' };
  const prevLen = previous.contentLength != null ? Number(previous.contentLength) : null;
  const nextLen = next.contentLength != null ? Number(next.contentLength) : null;
  if (prevLen != null && nextLen != null && prevLen > 0 && nextLen > 0 && prevLen !== nextLen) {
    return { sameFile: false, reason: `File size changed (${prevLen} → ${nextLen} bytes)` };
  }
  const prevEtag = (previous.etag || '').trim();
  const nextEtag = (next.etag || '').trim();
  if (prevEtag && nextEtag && normalizeEtag(prevEtag) !== normalizeEtag(nextEtag)) {
    return { sameFile: false, reason: `ETag changed (${prevEtag} → ${nextEtag})` };
  }
  return { sameFile: true, reason: '' };
}
