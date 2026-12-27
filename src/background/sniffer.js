// Non-blocking chrome.webRequest media sniffer + per-tab session store

import { LIMITS, STORAGE_KEYS } from '../shared/constants.js';
import {
  DEFAULT_SETTINGS,
  buildConvertedMp3Formats,
  createId,
  formatCodecLabel,
  getHostname,
  getRootDomain,
  guessExtFromContentType,
  isConvertedAudioFormat,
  isIgnoredMediaUrl,
  resolutionToLabel,
  sortMediaFormats,
  stripByteRangeParams
} from '../shared/schema.js';
import { getSettings as readSettings, listJobs, withStorageLock } from '../shared/storage.js';
import { parseDashManifest, parseHlsManifest } from './parsers.js';
import { clearHeaderRules, registerHeaderRules } from './dnr.js';
import { extractYoutubeVideoId, fetchFullYoutubeMedia, isYoutubeUrl } from './youtube.js';
import { extractViaNative } from './native.js';

// Bounded in-memory request header cache (short-lived within a single request lifecycle)
const requestHeadersCache = new Map();
const MAX_HEADER_CACHE = 400;

function rememberRequestHeaders(requestId, headersObj) {
  if (requestHeadersCache.size >= MAX_HEADER_CACHE) {
    const firstKey = requestHeadersCache.keys().next().value;
    requestHeadersCache.delete(firstKey);
  }
  requestHeadersCache.set(requestId, headersObj);
}

export function tabMediaKey(tabId) {
  return `${STORAGE_KEYS.TAB_MEDIA_PREFIX}${tabId}`;
}

export function tabMetaKey(tabId) {
  return `${STORAGE_KEYS.TAB_META_PREFIX}${tabId}`;
}

export function tabExtractedKey(tabId) {
  return `${STORAGE_KEYS.TAB_EXTRACTED_PREFIX}${tabId}`;
}

export async function getSettings() {
  return await readSettings();
}

export async function getTabMedia(tabId) {
  if (tabId == null || tabId < 0) return [];
  const key = tabMediaKey(tabId);
  const res = await chrome.storage.session.get(key);
  return Array.isArray(res[key]) ? res[key] : [];
}

export async function setTabMedia(tabId, items) {
  if (tabId == null || tabId < 0) return;
  const key = tabMediaKey(tabId);
  await chrome.storage.session.set({ [key]: items });
  await updateTabBadge(tabId, items.length);
}

export async function getTabMeta(tabId) {
  if (tabId == null || tabId < 0) return {};
  const key = tabMetaKey(tabId);
  const res = await chrome.storage.session.get(key);
  return res[key] || {};
}

export async function setTabMeta(tabId, patch) {
  if (tabId == null || tabId < 0) return;
  await withStorageLock(`tab:${tabId}`, async () => {
    const prev = await getTabMeta(tabId);
    const prevIgnored = Array.isArray(prev.ignoredAdUrls) ? prev.ignoredAdUrls : [];
    const incomingIgnored = Array.isArray(patch.ignoredAdUrls) ? patch.ignoredAdUrls : [];
    const mergedIgnored = Array.from(new Set([...prevIgnored, ...incomingIgnored])).slice(0, 60);
    const merged = {
      ...prev,
      ...patch,
      ...(mergedIgnored.length > 0 ? { ignoredAdUrls: mergedIgnored } : {})
    };
    await chrome.storage.session.set({ [tabMetaKey(tabId)]: merged });

    // Propagate improved page title/thumbnail/subtitles onto existing media items in this tab
    // and prune any URLs identified as DOM ad/tiny-clip elements when skipAdVideos is enabled.
    const items = await getTabMedia(tabId);
    if (items.length > 0) {
      const settings = await getSettings().catch(() => DEFAULT_SETTINGS);
      const ignoreSet = settings.skipAdVideos !== false && mergedIgnored.length > 0
        ? new Set(mergedIgnored.map((u) => stripByteRangeParams(u)))
        : null;
      let changed = false;
      const updated = [];
      for (const item of items) {
        const next = { ...item };
        if (ignoreSet && Array.isArray(next.formats)) {
          const filteredFmts = next.formats.filter((f) => !ignoreSet.has(stripByteRangeParams(f.url || '')));
          if (filteredFmts.length !== next.formats.length) {
            next.formats = filteredFmts;
            changed = true;
          }
          if (next.formats.length === 0 && !next.isDrm) {
            changed = true;
            continue;
          }
        }
        const isBareHostTitle = !next.title || next.title === 'Video' || next.title === next.host || /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(next.title.trim());
        if (isBareHostTitle && merged.title && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(merged.title.trim())) {
          next.title = merged.title;
          changed = true;
        }
        if (!next.thumbnail && merged.thumbnail) {
          next.thumbnail = merged.thumbnail;
          changed = true;
        }
        if (!next.duration && merged.duration) {
          next.duration = merged.duration;
          if (Array.isArray(next.formats)) {
            next.formats = next.formats.map((f) => {
              if (!f.sizeBytes && !f.estimatedBytes && (f.bandwidth || 0) > 0) {
                return { ...f, estimatedBytes: Math.round((merged.duration * f.bandwidth) / 8) };
              }
              return f;
            });
          }
          changed = true;
        }
        if (merged.isDrm && !next.isDrm) {
          next.isDrm = true;
          changed = true;
        }
        if (Array.isArray(merged.subtitles) && merged.subtitles.length > 0) {
          const existing = next.subtitles || [];
          const combined = [...existing];
          for (const sub of merged.subtitles) {
            if (!combined.some((s) => s.url === sub.url)) {
              combined.push(sub);
              changed = true;
            }
          }
          next.subtitles = combined;
        }
        updated.push(next);
      }
      if (changed) {
        await setTabMedia(tabId, updated);
      }
    }
  });
}

export async function clearTabMedia(tabId) {
  if (tabId == null || tabId < 0) return;
  await withStorageLock(`tab:${tabId}`, async () => {
    await chrome.storage.session.remove([
      tabMediaKey(tabId),
      tabMetaKey(tabId),
      tabExtractedKey(tabId),
      `${STORAGE_KEYS.SPLIT_YT_PREFIX}${tabId}`,
      `${STORAGE_KEYS.SPLIT_META_PREFIX}${tabId}`
    ]);
    await updateTabBadge(tabId, 0);
  });
}

export async function updateTabBadge(tabId, count) {
  try {
    // Don't overwrite an active global download progress badge
    const jobs = await listJobs();
    const hasActive = jobs.some((j) => j.status === 'downloading' || j.status === 'muxing');
    if (hasActive) return;

    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#FF6B5B' });
    if (chrome.action.setBadgeTextColor) {
      await chrome.action.setBadgeTextColor({ tabId, color: '#FFFFFF' });
    }
    await chrome.action.setBadgeText({ tabId, text: count > 0 ? String(Math.min(count, 99)) : '' });
  } catch {
    // Tab may have closed
  }
}

async function fetchManifestText(url, headers) {
  const tempJobId = createId('parse');
  await registerHeaderRules(tempJobId, [url], headers);
  try {
    for (const credMode of ['include', 'omit']) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const resp = await fetch(url, {
          credentials: credMode,
          signal: controller.signal
        });
        clearTimeout(timer);
        if (resp.ok) return await resp.text();
      } catch {
        // retry with next credentials mode
      }
    }
    return null;
  } finally {
    await clearHeaderRules(tempJobId);
  }
}

function getHeader(headers, name) {
  if (!Array.isArray(headers)) return '';
  const target = name.toLowerCase();
  const hit = headers.find((h) => h.name && h.name.toLowerCase() === target);
  return hit ? hit.value || '' : '';
}

function normalizeDedupKey(url, protocol) {
  const clean = stripByteRangeParams(url);
  try {
    const u = new URL(clean);
    if (u.hostname.includes('googlevideo.com')) {
      return `yt_${u.searchParams.get('id') || ''}_${u.searchParams.get('itag') || ''}`;
    }
    if (u.hostname.includes('fbcdn.net') || u.hostname.includes('cdninstagram.com')) {
      return `meta_${u.pathname}`;
    }
    return `${protocol}_${u.origin}${u.pathname}`;
  } catch {
    return `${protocol}_${clean}`;
  }
}

export function mergeMediaList(items, enriched) {
  const incomingRoot = getRootDomain(enriched.host || getHostname(enriched.sourceUrl));
  const incomingTitle = (enriched.title || '').trim().toLowerCase();

  // If authoritative native/youtube card arrives, replace noisy fallback sniff entries
  let workingItems = enriched.dedupKey.startsWith('youtube_') || enriched.dedupKey.startsWith('native_')
    ? items.filter(
      (x) => !x.dedupKey.startsWith('platform_youtube_sniff_') &&
        (!x.dedupKey.startsWith('youtube_') || x.dedupKey === enriched.dedupKey)
    )
    : [...items];

  // Group streams belonging to the same active video (same dedupKey, same CDN root domain, or same title)
  const existingIdx = workingItems.findIndex((x) => {
    if (x.dedupKey === enriched.dedupKey) return true;
    const xRoot = getRootDomain(x.host || getHostname(x.sourceUrl));
    if (incomingRoot && xRoot && incomingRoot === xRoot && incomingRoot !== 'youtube.com') return true;
    const xTitle = (x.title || '').trim().toLowerCase();
    if (incomingTitle && incomingTitle.length >= 6 && incomingTitle !== 'video' && xTitle === incomingTitle) {
      return true;
    }
    return false;
  });

  function formatDedupSignature(f) {
    const hasVideo = f.hasVideo !== false;
    const isConv = isConvertedAudioFormat(f);
    if (!hasVideo) {
      if (isConv) return `audio:conv:${f.ext || 'mp3'}:${f.mp3Bitrate || f.bandwidth || 0}`;
      return `audio:orig:${f.ext || 'm4a'}:${(f.codec || '').toLowerCase()}:${(f.label || '').toLowerCase()}`;
    }
    const fpsBucket = (f.fps || 0) >= 50 ? 60 : Math.round(f.fps || 0);
    const codec = (f.codec || '').toLowerCase();
    return `video:${f.height || 0}:${fpsBucket}:${codec}:${f.ext || 'mp4'}:${(f.label || '').toLowerCase()}`;
  }

  function normalizedFormatUrl(u) {
    if (!u) return '';
    try {
      const parsed = new URL(stripByteRangeParams(u));
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      return String(u).split('?')[0];
    }
  }

  function pruneAndSortFormats(list) {
    const hasResolvedVideo = list.some((f) => f.hasVideo !== false && (f.height || 0) > 0);
    const filtered = hasResolvedVideo
      ? list.filter((f) => !(f.hasVideo !== false && !(f.height || 0) && /^(hls|hls stream|auto|original|mp4|webm|video|mkv|hd)$/i.test((f.label || '').trim())))
      : list;

    // Group duplicate formats cleanly while preserving distinct real qualities (height, fps, codec, original vs converted)
    const grouped = [];
    for (const fmt of filtered) {
      const sig = formatDedupSignature(fmt);
      const normUrl = normalizedFormatUrl(fmt.url);
      const idx = grouped.findIndex((f) => {
        if (f.hasVideo !== fmt.hasVideo) return false;
        if (isConvertedAudioFormat(f) !== isConvertedAudioFormat(fmt)) return false;
        if (formatDedupSignature(f) === sig) return true;
        if (
          f.protocol !== 'dash' &&
          fmt.protocol !== 'dash' &&
          (f.height || 0) === (fmt.height || 0) &&
          normUrl &&
          normUrl === normalizedFormatUrl(f.url) &&
          f.protocol === fmt.protocol &&
          f.ext === fmt.ext
        ) {
          return true;
        }
        return false;
      });
      if (idx === -1) {
        grouped.push(fmt);
      } else {
        const cur = grouped[idx];
        const preferIncoming =
          (fmt.protocol === 'native' && cur.protocol !== 'native') ||
          (fmt.audioUrl && !cur.audioUrl) ||
          ((fmt.sizeBytes || 0) > (cur.sizeBytes || 0)) ||
          ((fmt.bandwidth || 0) > (cur.bandwidth || 0)) ||
          (fmt.codec && !cur.codec) ||
          ((fmt.fps || 0) > 0 && !(cur.fps || 0));
        if (preferIncoming) {
          grouped[idx] = { ...cur, ...fmt };
        }
      }
    }

    return sortMediaFormats(grouped);
  }

  if (existingIdx !== -1) {
    const prev = workingItems[existingIdx];
    const mergedFormats = [...prev.formats, ...enriched.formats];

    const mergedSubs = [...(prev.subtitles || [])];
    for (const s of enriched.subtitles || []) {
      if (!mergedSubs.some((x) => x.url === s.url)) mergedSubs.push(s);
    }

    const sortedFormats = pruneAndSortFormats(mergedFormats);
    const bestProtocol = sortedFormats.some((f) => f.protocol === 'native')
      ? 'native'
      : (sortedFormats.some((f) => f.protocol === 'hls') ? 'hls' : enriched.protocol || prev.protocol);

    workingItems[existingIdx] = {
      ...prev,
      dedupKey: enriched.dedupKey.startsWith('native_') || enriched.dedupKey.startsWith('youtube_') ? enriched.dedupKey : prev.dedupKey,
      sourceUrl: enriched.protocol === 'native' ? enriched.sourceUrl : (prev.sourceUrl || enriched.sourceUrl),
      host: prev.host || enriched.host,
      title: enriched.title && enriched.title !== 'Video' ? enriched.title : prev.title,
      thumbnail: enriched.thumbnail || prev.thumbnail,
      duration: enriched.duration || prev.duration,
      protocol: bestProtocol,
      isDrm: prev.isDrm || enriched.isDrm,
      drmReason: prev.drmReason || enriched.drmReason || '',
      headers: { ...prev.headers, ...enriched.headers },
      formats: sortedFormats,
      subtitles: mergedSubs,
      detectedAt: Date.now()
    };
  } else {
    workingItems.unshift({
      ...enriched,
      formats: pruneAndSortFormats(enriched.formats)
    });
    if (workingItems.length > LIMITS.MAX_TAB_MEDIA) workingItems.length = LIMITS.MAX_TAB_MEDIA;
  }

  // Always keep the richest multi-quality card first (so floating mascot gets best formats)
  workingItems.sort((a, b) => {
    const aScore = a.formats.filter((f) => f.hasVideo !== false && (f.height || 0) > 0).length * 10000 + (a.formats[0]?.height || 0);
    const bScore = b.formats.filter((f) => f.hasVideo !== false && (f.height || 0) > 0).length * 10000 + (b.formats[0]?.height || 0);
    return bScore - aScore;
  });

  return workingItems;
}

/**
 * Merge or add a MediaItem into the tab's session store cleanly (single-video deduplication).
 */
export async function upsertTabMedia(tabId, incoming) {
  if (tabId == null || tabId < 0 || !incoming) return;
  await withStorageLock(`tab:${tabId}`, async () => {
    const meta = await getTabMeta(tabId);
    const items = await getTabMedia(tabId);

    const enriched = {
      id: incoming.id || createId('med'),
      dedupKey: incoming.dedupKey || normalizeDedupKey(incoming.sourceUrl || '', incoming.protocol || 'direct'),
      sourceUrl: incoming.sourceUrl || '',
      host: incoming.host || getHostname(incoming.sourceUrl || meta.pageUrl || ''),
      title: incoming.title || meta.title || getHostname(meta.pageUrl || incoming.sourceUrl || '') || 'Video',
      thumbnail: incoming.thumbnail || meta.thumbnail || '',
      duration: incoming.duration || meta.duration || 0,
      protocol: incoming.protocol || 'direct',
      isDrm: Boolean(incoming.isDrm || meta.isDrm),
      drmReason: incoming.drmReason || meta.drmReason || '',
      headers: incoming.headers || {},
      formats: Array.isArray(incoming.formats) ? incoming.formats : [],
      subtitles: Array.isArray(incoming.subtitles) ? incoming.subtitles : (meta.subtitles || []),
      detectedAt: Date.now()
    };

    const settings = await getSettings().catch(() => DEFAULT_SETTINGS);
    const ignoreSet = settings.skipAdVideos !== false && Array.isArray(meta.ignoredAdUrls) && meta.ignoredAdUrls.length > 0
      ? new Set(meta.ignoredAdUrls.map((u) => stripByteRangeParams(u)))
      : null;
    if (ignoreSet) {
      enriched.formats = enriched.formats.filter((f) => !ignoreSet.has(stripByteRangeParams(f.url || '')));
    }

    if (enriched.formats.length === 0 && !enriched.isDrm) return;

    // On YouTube tabs, strictly gate to open /watch or /shorts videoId only (never homepage/hover previews)
    let currentTabUrl = meta.pageUrl || '';
    if (!currentTabUrl) {
      try {
        const tab = await chrome.tabs.get(tabId);
        currentTabUrl = tab?.url || '';
      } catch {
        // ignore
      }
    }
    if (isYoutubeUrl(currentTabUrl)) {
      const activeVid = extractYoutubeVideoId(currentTabUrl);
      if (!activeVid) return;
      if (
        (enriched.dedupKey.startsWith('youtube_') && enriched.dedupKey !== `youtube_${activeVid}`) ||
        (enriched.dedupKey.startsWith('native_') && !enriched.dedupKey.includes(activeVid))
      ) {
        return;
      }
    }

    // Backfill estimatedBytes when duration & bandwidth are known and exact sizeBytes is absent
    if (enriched.duration > 0) {
      enriched.formats = enriched.formats.map((f) => {
        if (!f.sizeBytes && !f.estimatedBytes && (f.bandwidth || 0) > 0) {
          return { ...f, estimatedBytes: Math.round((enriched.duration * f.bandwidth) / 8) };
        }
        return f;
      });
    }

    // Ensure direct/split/HLS videos expose an honest converted MP3 option (capped <= source bitrate)
    if (!enriched.isDrm && !enriched.formats.some((f) => f.protocol === 'mp3' || f.protocol === 'native_mp3')) {
      const origAudio = enriched.formats.find((f) => f.hasVideo === false && !isConvertedAudioFormat(f) && (f.protocol === 'direct' || f.protocol === 'hls'));
      const audioCandidate =
        origAudio ||
        enriched.formats.find((f) => f.audioUrl && f.protocol === 'split') ||
        enriched.formats.find((f) => (f.protocol === 'direct' || f.protocol === 'hls') && f.url);
      const mp3Src = audioCandidate?.audioUrl || audioCandidate?.url;
      if (mp3Src) {
        const sourceAudioBitrate = origAudio ? (origAudio.bandwidth || 0) : 0;
        const mp3Options = buildConvertedMp3Formats(
          { url: mp3Src, bitrate: sourceAudioBitrate },
          { duration: enriched.duration || 0, maxOptions: 1 }
        );
        enriched.formats.push(...mp3Options);
      }
    }

    const workingItems = mergeMediaList(items, enriched);
    await setTabMedia(tabId, workingItems);
  });
}

// Track split Meta (fbcdn/cdninstagram) & YouTube (googlevideo) video/audio pairs per tab
async function handleSplitPlatformStream(tabId, url, contentType, contentLength, headers) {
  const cleanUrl = stripByteRangeParams(url);
  const u = new URL(url);
  const host = u.hostname.toLowerCase();
  const isMeta = host.includes('fbcdn.net') || host.includes('cdninstagram.com');
  const isYoutube = host.includes('googlevideo.com');
  if (!isMeta && !isYoutube) return false;

  const mimeParam = (u.searchParams.get('mime') || contentType || '').toLowerCase();
  const isAudio = mimeParam.startsWith('audio/') || url.includes('mime=audio') || url.includes('_audio');
  const isVideo = mimeParam.startsWith('video/') || url.includes('mime=video') || (!isAudio && contentType.startsWith('video/'));
  if (!isAudio && !isVideo) return false;

  const pairKey = isYoutube
    ? `${STORAGE_KEYS.SPLIT_YT_PREFIX}${tabId}`
    : `${STORAGE_KEYS.SPLIT_META_PREFIX}${tabId}`;

  const state = await withStorageLock(`split:${tabId}`, async () => {
    const res = await chrome.storage.session.get(pairKey);
    const cur = res[pairKey] || { videos: [], audios: [] };

    if (isAudio) {
      if (!cur.audios.some((a) => a.url === cleanUrl)) {
        cur.audios.unshift({
          url: cleanUrl,
          mime: mimeParam,
          ext: mimeParam.includes('webm') ? 'webm' : 'm4a',
          sizeBytes: contentLength || 0
        });
        if (cur.audios.length > 4) cur.audios.length = 4;
      }
    } else if (isVideo) {
      // Ignore tiny initialization/preview fragments
      if (contentLength > 0 && contentLength < 60 * 1024 && !url.includes('bytestart') && !url.includes('range=')) {
        return null;
      }
      const itag = u.searchParams.get('itag') || '';
      const height = inferHeightFromItagOrUrl(itag, url);
      if (!cur.videos.some((v) => v.url === cleanUrl)) {
        cur.videos.unshift({
          url: cleanUrl,
          mime: mimeParam,
          height,
          label: height ? resolutionToLabel(height) : 'HD',
          ext: mimeParam.includes('webm') ? 'webm' : 'mp4',
          sizeBytes: contentLength || 0
        });
        if (cur.videos.length > 8) cur.videos.length = 8;
      }
    }

    await chrome.storage.session.set({ [pairKey]: cur });
    return cur;
  });

  if (!state) return true;

  // Only surface once we have at least one video track (pair with latest audio track if present)
  if (state.videos.length > 0) {
    const bestAudio = state.audios[0] || null;
    const formats = state.videos.map((v) => ({
      id: createId('fmt'),
      url: v.url,
      audioUrl: bestAudio ? bestAudio.url : null,
      height: v.height,
      label: v.label,
      ext: 'mp4',
      protocol: bestAudio ? 'split' : 'direct',
      hasVideo: true,
      hasAudio: true,
      sizeBytes: v.sizeBytes || 0
    }));

    if (bestAudio) {
      formats.push({
        id: createId('fmt'),
        url: bestAudio.url,
        audioUrl: null,
        height: 0,
        codec: formatCodecLabel('', bestAudio.mime, 'audio') || (bestAudio.ext === 'webm' ? 'Opus' : 'AAC'),
        label: 'Original Audio',
        ext: bestAudio.ext,
        protocol: 'direct',
        isOriginal: true,
        isConverted: false,
        hasVideo: false,
        hasAudio: true,
        sizeBytes: bestAudio.sizeBytes || 0
      });
    }

    await upsertTabMedia(tabId, {
      dedupKey: isYoutube ? `platform_youtube_sniff_${tabId}` : `platform_meta_sniff_${tabId}`,
      sourceUrl: cleanUrl,
      host: isYoutube ? 'youtube.com' : (host.includes('instagram') ? 'instagram.com' : 'facebook.com'),
      protocol: bestAudio ? 'split' : 'direct',
      headers,
      formats
    });
  }

  return true;
}

function inferHeightFromItagOrUrl(itag, url) {
  const itagMap = {
    '18': 360, '22': 720, '133': 240, '134': 360, '135': 480, '136': 720, '137': 1080,
    '160': 144, '242': 240, '243': 360, '244': 480, '247': 720, '248': 1080,
    '271': 1440, '298': 720, '299': 1080, '302': 720, '303': 1080, '308': 1440,
    '313': 2160, '315': 2160, '394': 144, '395': 240, '396': 360, '397': 480,
    '398': 720, '399': 1080, '400': 1440, '401': 2160
  };
  if (itag && itagMap[itag]) return itagMap[itag];
  const m = /(?:^|[_x/-])(2160|1440|1080|720|540|480|360|240)p?(?:[_./&-]|$)/i.exec(url);
  return m ? parseInt(m[1], 10) : 0;
}

async function processDetectedResponse(details) {
  const { tabId, url, responseHeaders, statusCode, requestId } = details;
  if (tabId == null || tabId < 0) return;
  if (statusCode && (statusCode < 200 || statusCode >= 400)) return;
  const settings = await getSettings();
  if (isIgnoredMediaUrl(url, settings.skipAdVideos !== false)) return;

  const contentType = getHeader(responseHeaders, 'content-type').toLowerCase();
  const contentLength = parseInt(getHeader(responseHeaders, 'content-length') || '0', 10) || 0;
  const reqHeaders = requestHeadersCache.get(requestId) || {};
  requestHeadersCache.delete(requestId);

  // Pull fallback referer from tab URL if not explicitly captured
  let headers = { ...reqHeaders };
  if (!headers.referer) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab?.url && tab.url.startsWith('http')) {
        headers.referer = tab.url;
        headers.origin = new URL(tab.url).origin;
      }
    } catch {
      // ignore
    }
  }

  const lowerUrl = url.toLowerCase();
  const pathname = (() => {
    try { return new URL(url).pathname.toLowerCase(); } catch { return lowerUrl; }
  })();

  // 1. HLS (.m3u8) detection (Anime, Unofficial streaming sites, X/Twitter, Vimeo, etc.)
  const isHls =
    contentType.includes('mpegurl') ||
    pathname.endsWith('.m3u8') ||
    lowerUrl.includes('.m3u8?');

  if (isHls) {
    const manifestText = await fetchManifestText(url, headers);
    if (!manifestText || !manifestText.includes('#EXTM3U')) return;

    const parsed = parseHlsManifest(manifestText, url);
    if (parsed.drmProtected) {
      await upsertTabMedia(tabId, {
        dedupKey: normalizeDedupKey(url, 'hls_drm'),
        sourceUrl: url,
        protocol: 'hls',
        isDrm: true,
        drmReason: parsed.drmSystems?.join(', ') || 'DRM protected',
        headers,
        formats: []
      });
      return;
    }
    if (parsed.isMaster && parsed.variants.length > 0) {
      const formats = [
        ...parsed.variants.map((v) => ({
          id: createId('fmt'),
          ...v
        })),
        ...parsed.audioTracks.map((a) => ({
          id: createId('fmt'),
          ...a
        }))
      ];
      await upsertTabMedia(tabId, {
        dedupKey: normalizeDedupKey(url, 'hls_master'),
        sourceUrl: url,
        protocol: 'hls',
        isDrm: false,
        headers,
        formats,
        subtitles: parsed.subtitles
      });
    } else if (!parsed.isMaster && parsed.segments.length >= 2) {
      // Skip tiny ad/bumper/loop HLS clips (< 5s) when skipAdVideos is enabled
      if (settings.skipAdVideos !== false && !parsed.isLive && parsed.duration > 0 && parsed.duration < 5) {
        return;
      }
      // Media playlist — avoid cluttering if we already captured a master playlist from the same host with variants
      const existing = await getTabMedia(tabId);
      const alreadyHasMaster = existing.some(
        (m) => m.protocol === 'hls' && m.formats.some((f) => f.url === url)
      );
      if (alreadyHasMaster) return;

      const height = inferHeightFromItagOrUrl('', url);
      await upsertTabMedia(tabId, {
        dedupKey: normalizeDedupKey(url, 'hls_media'),
        sourceUrl: url,
        protocol: 'hls',
        isDrm: false,
        duration: parsed.duration || 0,
        headers,
        formats: [{
          id: createId('fmt'),
          url,
          height,
          label: height ? resolutionToLabel(height) : 'HLS Stream',
          ext: 'mp4',
          protocol: 'hls',
          hasVideo: true,
          hasAudio: true,
          segmentCount: parsed.segments.length
        }]
      });
    }
    return;
  }

  // 2. DASH (.mpd) detection (Reddit, Vimeo, streaming embeds)
  const isDash =
    contentType.includes('dash+xml') ||
    pathname.endsWith('.mpd') ||
    lowerUrl.includes('.mpd?');

  if (isDash) {
    const xmlText = await fetchManifestText(url, headers);
    if (!xmlText || !xmlText.includes('<MPD')) return;

    const parsed = parseDashManifest(xmlText, url);
    if (parsed.drmProtected) {
      await upsertTabMedia(tabId, {
        dedupKey: normalizeDedupKey(url, 'dash'),
        sourceUrl: url,
        protocol: 'dash',
        isDrm: true,
        drmReason: parsed.drmSystems?.join(', ') || 'DRM protected',
        duration: parsed.duration || 0,
        headers,
        formats: []
      });
      return;
    }
    if (parsed.formats.length > 0) {
      await upsertTabMedia(tabId, {
        dedupKey: normalizeDedupKey(url, 'dash'),
        sourceUrl: url,
        protocol: 'dash',
        isDrm: false,
        duration: parsed.duration || 0,
        headers,
        formats: parsed.formats.map((f) => ({ id: createId('fmt'), ...f }))
      });
    }
    return;
  }

  // 3. Split platform streams (Meta fbcdn / cdninstagram & YouTube googlevideo fallback)
  const handledSplit = await handleSplitPlatformStream(tabId, url, contentType, contentLength, headers);
  if (handledSplit) return;

  // 4. Direct progressive MP4 / WebM / MKV video files
  const isDirectVideo =
    (contentType.startsWith('video/') && !contentType.includes('mp2t')) ||
    pathname.endsWith('.mp4') ||
    pathname.endsWith('.webm') ||
    pathname.endsWith('.mkv') ||
    pathname.endsWith('.m4v');

  if (isDirectVideo) {
    // Ignore tiny video segments (.m4s, tiny preview loops, ads)
    if (pathname.endsWith('.m4s') || pathname.endsWith('.ts')) return;
    const settings = await getSettings();
    const minBytes = settings.minSizeBytes || DEFAULT_SETTINGS.minSizeBytes;
    if (contentLength > 0 && contentLength < minBytes) return;

    const ext = guessExtFromContentType(contentType, url);
    const height = inferHeightFromItagOrUrl('', url);
    await upsertTabMedia(tabId, {
      dedupKey: normalizeDedupKey(url, 'direct'),
      sourceUrl: url,
      protocol: 'direct',
      headers,
      formats: [{
        id: createId('fmt'),
        url,
        height,
        label: height ? resolutionToLabel(height) : ext.toUpperCase(),
        ext,
        protocol: 'direct',
        hasVideo: true,
        hasAudio: true,
        sizeBytes: contentLength
      }]
    });
  }
}

export function initSniffer() {
  const onSendHeadersListener = (details) => {
    if (details.tabId < 0) return;
    const referer = getHeader(details.requestHeaders, 'referer');
    const origin = getHeader(details.requestHeaders, 'origin');
    const userAgent = getHeader(details.requestHeaders, 'user-agent');
    const cookie = getHeader(details.requestHeaders, 'cookie');
    if (referer || origin || userAgent || cookie) {
      rememberRequestHeaders(details.requestId, {
        ...(referer ? { referer } : {}),
        ...(origin ? { origin } : {}),
        ...(userAgent ? { 'user-agent': userAgent } : {}),
        ...(cookie ? { cookie } : {})
      });
    }
  };

  // Chrome requires 'extraHeaders' for Referer/Origin; Firefox rejects 'extraHeaders'
  try {
    chrome.webRequest.onSendHeaders.addListener(
      onSendHeadersListener,
      { urls: ['<all_urls>'] },
      ['requestHeaders', 'extraHeaders']
    );
  } catch {
    chrome.webRequest.onSendHeaders.addListener(
      onSendHeadersListener,
      { urls: ['<all_urls>'] },
      ['requestHeaders']
    );
  }

  chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
      processDetectedResponse(details).catch(() => {});
    },
    { urls: ['<all_urls>'] },
    ['responseHeaders']
  );

  // Clear per-tab media when tab closes or navigates to a brand-new page URL
  chrome.tabs.onRemoved.addListener((tabId) => {
    clearTabMedia(tabId).catch(() => {});
  });

  chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
    if (changeInfo.url) {
      const meta = await getTabMeta(tabId);
      if (meta.pageUrl !== changeInfo.url) {
        await clearTabMedia(tabId);
        await setTabMeta(tabId, { pageUrl: changeInfo.url });

        const ytVid = extractYoutubeVideoId(changeInfo.url);
        if (ytVid) {
          const settings = await getSettings();
          const extractPromise = settings.companion_enabled
            ? extractViaNative(changeInfo.url, {}, settings.proxyUrl || '').then((m) => m || fetchFullYoutubeMedia(ytVid))
            : fetchFullYoutubeMedia(ytVid);
          extractPromise
            .then((media) => {
              if (media) upsertTabMedia(tabId, media);
            })
            .catch(() => {});
        }
      }
    }
  });
}
