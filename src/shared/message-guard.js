// @ts-check
// Strict validation & authorization guards for page-script messages and runtime IPC.
// Security invariant: a web page must NEVER be able to start, pause, cancel, or modify downloads,
// inject non-http(s) URLs, forge request headers, or invoke privileged extension actions.

import { isIgnoredMediaUrl } from './schema.js';

const ALLOWED_PAGE_WINDOW_TYPES = new Set(
  typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__
    ? ['DLOADER_ROUTE_CHANGE', 'DLOADER_PLATFORM_MEDIA']
    : ['DLOADER_ROUTE_CHANGE', 'DLOADER_YOUTUBE_PLAYER_RAW', 'DLOADER_PLATFORM_MEDIA']
);

const ALLOWED_PAGE_PROTOCOLS = new Set(['direct', 'hls', 'dash', 'split']);
const ALLOWED_EXTS = new Set(['mp4', 'webm', 'mkv', 'mov', 'm4v', 'ogg', 'ogv', 'm4a', 'mp3', 'ts']);

/** Actions that an unprivileged web-tab content script may always send (tab-scoped read/report only). */
const CONTENT_DISCOVERY_ACTIONS = new Set(
  typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__
    ? ['PAGE_META_UPDATE', 'REPORT_PLATFORM_MEDIA', 'CLEAR_TAB_MEDIA', 'GET_MY_TAB_MEDIA']
    : ['PAGE_META_UPDATE', 'REPORT_PLATFORM_MEDIA', 'REPORT_YOUTUBE_RAW', 'CLEAR_TAB_MEDIA', 'GET_MY_TAB_MEDIA']
);

/** Actions that a web-tab content script may ONLY invoke when inlineButton is explicitly enabled AND backed by tab store. */
const CONTENT_INLINE_DOWNLOAD_ACTIONS = new Set([
  'START_DOWNLOAD',
  'DOWNLOAD_SUBTITLE',
  'DOWNLOAD_THUMBNAIL'
]);

/**
 * Check whether a URL is a valid http(s) URL (blocks file:, javascript:, data:, chrome:, chrome-extension:, etc.).
 * @param {unknown} raw
 * @returns {string}
 */
export function sanitizeHttpUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096) return '';
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.toString();
  } catch {
    return '';
  }
}

/**
 * Clamp and trim untrusted text fields.
 * @param {unknown} val
 * @param {number} maxLen
 * @returns {string}
 */
function clampText(val, maxLen = 200) {
  if (typeof val !== 'string') return '';
  return val.replace(/[\x00-\x1f]/g, ' ').trim().slice(0, maxLen);
}

/**
 * Clamp non-negative finite number.
 * @param {unknown} val
 * @param {number} max
 * @returns {number}
 */
function clampNum(val, max = 1e12) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(max, n);
}

/**
 * Normalize a URL to its SPA route identity (origin + pathname + search, plus hash only if hash-routed `#/...`).
 * Plain document anchor hashes (`#comments`, `#t=30`) do not change the route.
 * @param {string} rawUrl
 * @returns {string}
 */
export function normalizeRouteUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const hashRoute = u.hash && (u.hash.startsWith('#/') || u.hash.startsWith('#!/')) ? u.hash : '';
    return `${u.origin}${u.pathname}${u.search}${hashRoute}`;
  } catch {
    return String(rawUrl || '').split('#')[0];
  }
}

/**
 * Return true if navigating from `prevUrl` to `nextUrl` represents an SPA route change that should clear stale tab media.
 * @param {string} prevUrl
 * @param {string} nextUrl
 * @returns {boolean}
 */
export function shouldClearOnRouteChange(prevUrl, nextUrl) {
  if (!prevUrl || !nextUrl) return false;
  return normalizeRouteUrl(prevUrl) !== normalizeRouteUrl(nextUrl);
}

/**
 * Extract YouTube videoId from a URL strictly.
 * @param {string} pageUrl
 * @returns {string | null}
 */
function extractYoutubeVidFromUrl(pageUrl) {
  if (typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__) return null;
  try {
    const u = new URL(pageUrl);
    if (!u.hostname.toLowerCase().includes('youtube.com')) return null;
    let vid = null;
    if (u.pathname.startsWith('/watch')) vid = u.searchParams.get('v');
    else if (u.pathname.startsWith('/shorts/')) vid = u.pathname.split('/')[2] || null;
    else if (u.pathname.startsWith('/embed/')) vid = u.pathname.split('/')[2] || null;
    return vid && /^[a-zA-Z0-9_-]{11}$/.test(vid) ? vid : null;
  } catch {
    return null;
  }
}

/**
 * Validate and sanitize a `DLOADER_PLATFORM_MEDIA` payload (from page-hook or content script).
 * Strips attacker-supplied headers, drops non-http(s) URLs, forbids `native*` protocols, and bounds sizes.
 * @param {any} payload
 * @param {string} pageUrl
 * @returns {{ ok: boolean, media?: any, reason?: string }}
 */
export function sanitizePlatformMediaPayload(payload, pageUrl) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, reason: 'invalid_payload' };
  }

  const pageHttp = sanitizeHttpUrl(pageUrl);
  let pageOrigin = '';
  let pageHost = '';
  if (pageHttp) {
    try {
      const pu = new URL(pageHttp);
      pageOrigin = pu.origin;
      pageHost = pu.hostname.replace(/^www\./, '');
    } catch {
      // ignore
    }
  }

  const rawFormats = Array.isArray(payload.formats) ? payload.formats.slice(0, 40) : [];
  const cleanFormats = [];
  for (const f of rawFormats) {
    if (!f || typeof f !== 'object') continue;
    const protocol = clampText(f.protocol || 'direct', 20).toLowerCase();
    if (!ALLOWED_PAGE_PROTOCOLS.has(protocol)) continue;
    const url = sanitizeHttpUrl(f.url);
    if (!url || isIgnoredMediaUrl(url, true)) continue;
    const audioUrl = f.audioUrl ? sanitizeHttpUrl(f.audioUrl) : null;
    if (f.audioUrl && !audioUrl) continue;

    const extRaw = clampText(f.ext || 'mp4', 10).toLowerCase();
    const ext = ALLOWED_EXTS.has(extRaw) ? extRaw : 'mp4';

    cleanFormats.push({
      id: clampText(f.id, 64) || undefined,
      url,
      audioUrl: audioUrl || null,
      height: Math.round(clampNum(f.height, 8640)),
      width: Math.round(clampNum(f.width, 15360)),
      fps: clampNum(f.fps, 240),
      bandwidth: Math.round(clampNum(f.bandwidth, 5e8)),
      codec: clampText(f.codec, 32),
      codecs: clampText(f.codecs, 96),
      tier: clampText(f.tier, 24),
      label: clampText(f.label, 64) || (ext ? ext.toUpperCase() : 'Original'),
      ext,
      protocol,
      isOriginal: Boolean(f.isOriginal),
      isConverted: false,
      hasVideo: f.hasVideo !== false,
      hasAudio: f.hasAudio !== false,
      sizeBytes: Math.round(clampNum(f.sizeBytes, 1e12)),
      estimatedBytes: Math.round(clampNum(f.estimatedBytes, 1e12))
    });
  }

  const isDrm = Boolean(payload.isDrm);
  if (cleanFormats.length === 0 && !isDrm) {
    return { ok: false, reason: 'no_valid_formats' };
  }

  const topProtocol = clampText(payload.protocol || cleanFormats[0]?.protocol || 'direct', 20).toLowerCase();
  if (!ALLOWED_PAGE_PROTOCOLS.has(topProtocol)) {
    return { ok: false, reason: 'forbidden_protocol' };
  }

  const rawSubs = Array.isArray(payload.subtitles) ? payload.subtitles.slice(0, 16) : [];
  const subtitles = [];
  for (const s of rawSubs) {
    const sUrl = sanitizeHttpUrl(s?.url);
    if (!sUrl) continue;
    subtitles.push({
      url: sUrl,
      label: clampText(s.label || s.lang || 'Subtitles', 64),
      lang: clampText(s.lang, 16)
    });
  }

  // Thumbnail may be an http(s) URL or a small data:image/jpeg capture (from isolated world only; block svg/html data URIs)
  let thumbnail = sanitizeHttpUrl(payload.thumbnail);
  if (!thumbnail && typeof payload.thumbnail === 'string' && /^data:image\/(jpeg|png|webp);base64,/i.test(payload.thumbnail) && payload.thumbnail.length < 150000) {
    thumbnail = payload.thumbnail;
  }

  const sourceUrl = sanitizeHttpUrl(payload.sourceUrl) || pageHttp || cleanFormats[0]?.url || '';
  const dedupKey = clampText(payload.dedupKey, 200);
  const blockedPrefix = typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__
    ? dedupKey.startsWith('native_')
    : (dedupKey.startsWith('native_') || dedupKey.startsWith('youtube_'));
  const safeDedupKey = dedupKey && !blockedPrefix ? dedupKey : '';

  return {
    ok: true,
    media: {
      ...(safeDedupKey ? { dedupKey: safeDedupKey } : {}),
      sourceUrl,
      host: clampText(payload.host, 120) || pageHost,
      title: clampText(payload.title, 200),
      thumbnail,
      duration: clampNum(payload.duration, 86400 * 7),
      protocol: topProtocol,
      isDrm,
      drmReason: clampText(payload.drmReason, 120),
      // NEVER accept attacker-supplied headers (cookie, authorization, etc.) from page payloads
      headers: pageHttp ? { referer: pageHttp, origin: pageOrigin } : {},
      formats: cleanFormats,
      subtitles
    }
  };
}

/**
 * Validate a `window.postMessage` event received by the isolated content script from the MAIN world.
 * @param {any} eventData
 * @param {string} eventOrigin
 * @param {string} pageUrl
 * @returns {{ ok: boolean, type?: string, url?: string, videoId?: string, playerJsUrl?: string, playerResponse?: any, media?: any, reason?: string }}
 */
export function validatePageWindowMessage(eventData, eventOrigin, pageUrl) {
  if (!eventData || typeof eventData !== 'object' || Array.isArray(eventData)) {
    return { ok: false, reason: 'invalid_message' };
  }
  const type = typeof eventData.type === 'string' ? eventData.type : '';
  if (!ALLOWED_PAGE_WINDOW_TYPES.has(type)) {
    return { ok: false, reason: 'disallowed_type' };
  }

  // Strict same-origin check
  try {
    const expectedOrigin = new URL(pageUrl).origin;
    if (expectedOrigin !== 'null' && eventOrigin !== expectedOrigin) {
      return { ok: false, reason: 'origin_mismatch' };
    }
  } catch {
    return { ok: false, reason: 'invalid_page_url' };
  }

  if (type === 'DLOADER_ROUTE_CHANGE') {
    // Never trust page-supplied URL; always use isolated world's own window.location.href
    return { ok: true, type, url: pageUrl };
  }

  if (!(typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__) && type === 'DLOADER_YOUTUBE_PLAYER_RAW') {
    const activeVid = extractYoutubeVidFromUrl(pageUrl);
    const p = eventData.payload;
    const vid = typeof p?.videoId === 'string' ? p.videoId : '';
    if (!activeVid || !vid || vid !== activeVid) {
      return { ok: false, reason: 'youtube_video_mismatch' };
    }
    if (!p?.playerResponse || typeof p.playerResponse !== 'object') {
      return { ok: false, reason: 'invalid_player_response' };
    }

    const filterYtFormats = (arr) => {
      if (!Array.isArray(arr)) return [];
      return arr.slice(0, 80).filter((f) => {
        if (!f || typeof f !== 'object') return false;
        if (f.url && !sanitizeHttpUrl(f.url)) return false;
        return true;
      });
    };

    const pr = p.playerResponse;
    const sd = pr.streamingData && typeof pr.streamingData === 'object' ? pr.streamingData : {};
    const hlsUrl = sd.hlsManifestUrl ? sanitizeHttpUrl(sd.hlsManifestUrl) : '';
    const playerJsUrl = typeof p.playerJsUrl === 'string' && p.playerJsUrl.length <= 512 &&
      (p.playerJsUrl === '' || p.playerJsUrl.startsWith('/s/player/') || sanitizeHttpUrl(p.playerJsUrl).includes('youtube.com/s/player/'))
      ? p.playerJsUrl
      : '';

    return {
      ok: true,
      type,
      videoId: vid,
      playerJsUrl,
      playerResponse: {
        videoDetails: pr.videoDetails && typeof pr.videoDetails === 'object'
          ? {
              videoId: vid,
              title: clampText(pr.videoDetails.title, 200),
              lengthSeconds: clampText(String(pr.videoDetails.lengthSeconds || ''), 16),
              thumbnail: pr.videoDetails.thumbnail || null
            }
          : { videoId: vid },
        streamingData: {
          formats: filterYtFormats(sd.formats),
          adaptiveFormats: filterYtFormats(sd.adaptiveFormats),
          hlsManifestUrl: hlsUrl
        },
        captions: pr.captions && typeof pr.captions === 'object' ? pr.captions : null
      }
    };
  }

  if (type === 'DLOADER_PLATFORM_MEDIA') {
    const res = sanitizePlatformMediaPayload(eventData.payload, pageUrl);
    if (!res.ok) return { ok: false, reason: res.reason };
    return { ok: true, type, media: res.media };
  }

  return { ok: false, reason: 'disallowed_type' };
}

/**
 * Authorize an incoming `chrome.runtime.onMessage` call in the Background Service Worker.
 * Distinguishes privileged extension pages (`popup.html`, `manager.html`, `offscreen.html`) from
 * unprivileged web-tab content scripts (`sender.url` is `http(s)://...`).
 *
 * @param {any} msg
 * @param {any} sender
 * @param {{ extId?: string, extOrigin?: string, inlineButtonEnabled?: boolean }} [opts]
 * @returns {{ allowed: boolean, isExtensionPage: boolean, reason?: string }}
 */
export function authorizeRuntimeMessage(msg, sender, opts = {}) {
  if (!msg || typeof msg !== 'object' || typeof msg.action !== 'string') {
    return { allowed: false, isExtensionPage: false, reason: 'invalid_message' };
  }

  const extId = opts.extId || '';
  const extOrigin = opts.extOrigin || '';
  if (extId && sender?.id && sender.id !== extId) {
    return { allowed: false, isExtensionPage: false, reason: 'foreign_sender' };
  }

  const senderUrl = typeof sender?.url === 'string' ? sender.url : '';
  const isExtensionPage = extOrigin
    ? (senderUrl ? senderUrl.startsWith(extOrigin) : !sender?.tab)
    : !sender?.tab;

  if (isExtensionPage) {
    return { allowed: true, isExtensionPage: true };
  }

  // Unprivileged web-tab content script
  if (CONTENT_DISCOVERY_ACTIONS.has(msg.action)) {
    return { allowed: true, isExtensionPage: false };
  }

  if (CONTENT_INLINE_DOWNLOAD_ACTIONS.has(msg.action)) {
    if (opts.inlineButtonEnabled) {
      return { allowed: true, isExtensionPage: false };
    }
    return {
      allowed: false,
      isExtensionPage: false,
      reason: 'Forbidden: web pages cannot start downloads'
    };
  }

  return {
    allowed: false,
    isExtensionPage: false,
    reason: `Forbidden: web pages cannot invoke ${msg.action}`
  };
}
