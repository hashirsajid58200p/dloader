// Dloader YouTube Multi-Client Innertube Extractor + Safe No-Eval Static signatureCipher Decipher
// Unlocks full SD -> 4K UHD (2160p) video formats, M4A/Opus audio, real MP3 options, and subtitles.

import { createId, qualityRank, resolutionToLabel } from '../shared/schema.js';
import { parseHlsManifest } from './parsers.js';

const cipherCache = new Map(); // playerJsUrl -> [{ op: 'reverse'|'splice'|'swap', arg: number }]

export function extractYoutubeVideoId(rawUrl) {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    if (!u.hostname.includes('youtube.com') && !u.hostname.includes('youtu.be')) return null;
    if (u.hostname.includes('youtu.be')) {
      return u.pathname.replace(/^\//, '').split('/')[0] || null;
    }
    if (u.pathname.startsWith('/watch')) {
      return u.searchParams.get('v') || null;
    }
    if (u.pathname.startsWith('/shorts/')) {
      return u.pathname.split('/')[2] || null;
    }
    return null;
  } catch {
    return null;
  }
}

export function isYoutubeUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const h = new URL(rawUrl).hostname;
    return h.includes('youtube.com') || h.includes('youtu.be');
  } catch {
    return false;
  }
}

function qualityTier(height) {
  if (height >= 2160) return '4K UHD';
  if (height >= 1440) return '2K QHD';
  if (height >= 1080) return 'FHD';
  if (height >= 720) return 'HD';
  if (height > 0) return 'SD';
  return '';
}

function parseCodecLabel(mimeType = '') {
  const m = /codecs="([^"]+)"/i.exec(mimeType);
  const raw = (m ? m[1] : '').toLowerCase();
  if (raw.startsWith('avc1')) return 'H.264';
  if (raw.startsWith('av01')) return 'AV1';
  if (raw.startsWith('vp9') || raw.startsWith('vp09')) return 'VP9';
  if (raw.startsWith('mp4a')) return 'AAC';
  if (raw.includes('opus')) return 'Opus';
  return '';
}

// ----- Safe Static (No-Eval) signatureCipher Parser for YouTube base.js -----

export function parseDecipherOpsFromPlayerJs(jsText) {
  if (!jsText) return null;

  // Locate primary signature decipher function: x=function(a){a=a.split("");OBJ.fn(a,3);...;return a.join("")}
  const fnPatterns = [
    /\b[a-zA-Z0-9_$]{2,}\s*=\s*function\s*\(\s*a\s*\)\s*\{\s*a\s*=\s*a\.split\(\s*""\s*\)\s*;([\s\S]{10,600}?);\s*return\s+a\.join\(\s*""\s*\)\s*\}/,
    /function\s+[a-zA-Z0-9_$]{2,}\s*\(\s*a\s*\)\s*\{\s*a\s*=\s*a\.split\(\s*""\s*\)\s*;([\s\S]{10,600}?);\s*return\s+a\.join\(\s*""\s*\)\s*\}/
  ];

  let body = '';
  for (const re of fnPatterns) {
    const m = re.exec(jsText);
    if (m && m[1]) {
      body = m[1];
      break;
    }
  }
  if (!body) return null;

  // Identify helper object name (e.g. `Ab.cd(a, 5)` or `Ab["cd"](a, 5)`)
  const callRegex = /([a-zA-Z0-9_$]+)(?:\.([a-zA-Z0-9_$]+)|\["([^"]+)"\])\(\s*a\s*(?:,\s*(\d+))?\s*\)/g;
  const calls = [];
  let objName = '';
  let cm;
  while ((cm = callRegex.exec(body)) !== null) {
    objName = cm[1];
    calls.push({
      method: cm[2] || cm[3],
      arg: cm[4] ? parseInt(cm[4], 10) : 0
    });
  }
  if (!objName || calls.length === 0) return null;

  // Extract helper object definition: var OBJ={...};
  const escapedObj = objName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const objRegex = new RegExp(`var\\s+${escapedObj}\\s*=\\s*\\{([\\s\\S]{10,800}?)\\}\\s*;`);
  const objMatch = objRegex.exec(jsText);
  if (!objMatch) return null;

  const helperBody = objMatch[1];
  const methodMap = new Map();
  const methodRegex = /([a-zA-Z0-9_$]+)\s*:\s*function\s*\([^)]*\)\s*\{([^}]+)\}/g;
  let mm;
  while ((mm = methodRegex.exec(helperBody)) !== null) {
    const name = mm[1];
    const code = mm[2];
    if (code.includes('reverse')) {
      methodMap.set(name, 'reverse');
    } else if (code.includes('splice')) {
      methodMap.set(name, 'splice');
    } else {
      methodMap.set(name, 'swap');
    }
  }

  const ops = [];
  for (const c of calls) {
    const op = methodMap.get(c.method);
    if (!op) return null;
    ops.push({ op, arg: c.arg });
  }
  return ops.length > 0 ? ops : null;
}

export function applyDecipherOps(sig, ops) {
  const arr = String(sig).split('');
  for (const step of ops) {
    if (step.op === 'reverse') {
      arr.reverse();
    } else if (step.op === 'splice') {
      arr.splice(0, step.arg);
    } else if (step.op === 'swap') {
      const idx = step.arg % arr.length;
      const tmp = arr[0];
      arr[0] = arr[idx];
      arr[idx] = tmp;
    }
  }
  return arr.join('');
}

async function getDecipherOps(playerJsUrl) {
  if (!playerJsUrl) return null;
  const fullUrl = playerJsUrl.startsWith('http')
    ? playerJsUrl
    : `https://www.youtube.com${playerJsUrl}`;

  if (cipherCache.has(fullUrl)) return cipherCache.get(fullUrl);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(fullUrl, { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const text = await resp.text();
    const ops = parseDecipherOpsFromPlayerJs(text);
    if (ops) cipherCache.set(fullUrl, ops);
    return ops;
  } catch {
    return null;
  }
}

function decipherFormatUrl(rawFormat, ops) {
  if (rawFormat.url) return rawFormat.url;
  const cipherStr = rawFormat.signatureCipher || rawFormat.cipher;
  if (!cipherStr || !ops) return null;

  const params = new URLSearchParams(cipherStr);
  const baseUrl = params.get('url');
  const s = params.get('s');
  const sp = params.get('sp') || 'signature';
  if (!baseUrl || !s) return null;

  try {
    const u = new URL(baseUrl);
    u.searchParams.set(sp, applyDecipherOps(s, ops));
    return u.toString();
  } catch {
    return null;
  }
}

// ----- Multi-Client Innertube API Fetcher -----

const INNERTUBE_CLIENTS = [
  {
    name: 'ANDROID_VR',
    headers: {
      'Content-Type': 'application/json',
      'X-YouTube-Client-Name': '28',
      'X-YouTube-Client-Version': '1.65.10'
    },
    context: {
      client: {
        clientName: 'ANDROID_VR',
        clientVersion: '1.65.10',
        deviceMake: 'Oculus',
        deviceModel: 'Quest 3',
        osName: 'Android',
        osVersion: '12L',
        androidSdkVersion: 32,
        hl: 'en',
        gl: 'US'
      }
    }
  },
  {
    name: 'TVHTML5',
    headers: {
      'Content-Type': 'application/json',
      'X-YouTube-Client-Name': '7',
      'X-YouTube-Client-Version': '7.20250219.16.00'
    },
    context: {
      client: {
        clientName: 'TVHTML5',
        clientVersion: '7.20250219.16.00',
        platform: 'TV',
        hl: 'en',
        gl: 'US'
      }
    }
  },
  {
    name: 'IOS',
    headers: {
      'Content-Type': 'application/json',
      'X-YouTube-Client-Name': '5',
      'X-YouTube-Client-Version': '20.10.4'
    },
    context: {
      client: {
        clientName: 'IOS',
        clientVersion: '20.10.4',
        deviceMake: 'Apple',
        deviceModel: 'iPhone16,2',
        osName: 'iPhone',
        osVersion: '18.3.2.22D82',
        hl: 'en',
        gl: 'US'
      }
    }
  },
  {
    name: 'WEB_EMBEDDED',
    headers: {
      'Content-Type': 'application/json',
      'X-YouTube-Client-Name': '56',
      'X-YouTube-Client-Version': '1.20250219.01.00'
    },
    context: {
      client: {
        clientName: 'WEB_EMBEDDED_PLAYER',
        clientVersion: '1.20250219.01.00',
        hl: 'en',
        gl: 'US'
      },
      thirdParty: {
        embedUrl: 'https://www.youtube.com/'
      }
    }
  }
];

async function queryInnertubeClient(videoId, clientDef) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const resp = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      credentials: 'include',
      headers: clientDef.headers,
      body: JSON.stringify({
        context: clientDef.context,
        videoId,
        contentCheckOk: true,
        racyCheckOk: true
      }),
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const data = await resp.json();
    if (data?.playabilityStatus?.status !== 'OK' || !data?.streamingData) return null;
    return data;
  } catch {
    clearTimeout(timer);
    return null;
  }
}

/**
 * Build our normalized MediaItem (SD -> 4K UHD video + MP3/M4A audio + subtitles)
 * from one or more YouTube playerResponse payloads.
 */
export async function buildYoutubeMediaFromResponses(videoId, responses, playerJsUrl = '') {
  const validResponses = (responses || []).filter((r) => r && r.streamingData);
  if (validResponses.length === 0) return null;

  // Check if any adaptive format needs signatureCipher decryption
  let ops = null;
  const needsCipher = validResponses.some((r) =>
    [...(r.streamingData.formats || []), ...(r.streamingData.adaptiveFormats || [])].some(
      (f) => !f.url && (f.signatureCipher || f.cipher)
    )
  );
  if (needsCipher && playerJsUrl) {
    ops = await getDecipherOps(playerJsUrl);
  }

  let vd = null;
  const allProgressive = [];
  const allAdaptive = [];
  const captionMap = new Map();
  let hlsManifestUrl = '';

  for (const data of validResponses) {
    if (!vd && data.videoDetails) vd = data.videoDetails;
    const sd = data.streamingData;
    if (!hlsManifestUrl && sd.hlsManifestUrl) hlsManifestUrl = sd.hlsManifestUrl;

    for (const f of sd.formats || []) {
      const url = decipherFormatUrl(f, ops);
      if (url) allProgressive.push({ ...f, url });
    }
    for (const f of sd.adaptiveFormats || []) {
      const url = decipherFormatUrl(f, ops);
      if (url) allAdaptive.push({ ...f, url });
    }
    for (const c of data.captions?.playerCaptionsTracklistRenderer?.captionTracks || []) {
      if (c.baseUrl && !captionMap.has(c.languageCode || c.baseUrl)) {
        captionMap.set(c.languageCode || c.baseUrl, {
          url: `${c.baseUrl}&fmt=vtt`,
          label: c.name?.simpleText || c.languageCode || 'Subtitles',
          lang: c.languageCode || ''
        });
      }
    }
  }

  const duration = parseInt(vd?.lengthSeconds || '0', 10) || 0;
  const thumbs = vd?.thumbnail?.thumbnails || [];
  const thumbnail = thumbs.length > 0
    ? thumbs[thumbs.length - 1].url
    : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  // Pick best audio streams (AAC/M4A for MP4 muxing & MP3 conversion, Opus/WebM for WebM muxing)
  const audioStreams = allAdaptive
    .filter((f) => (f.mimeType || '').startsWith('audio/'))
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));

  const bestMp4Audio = audioStreams.find((a) => (a.mimeType || '').includes('audio/mp4')) || audioStreams[0] || null;
  const bestWebmAudio = audioStreams.find((a) => (a.mimeType || '').includes('audio/webm')) || audioStreams[0] || null;

  const videoByKey = new Map();

  // 1. Adaptive formats (144p -> 480p -> 720p -> 1080p -> 1440p -> 2160p 4K UHD)
  // Preferred over progressive itag 18 because ANDROID_VR/IOS adaptive URLs reliably serve HTTP 206
  // while progressive itag 18 frequently returns HTTP 403 without a PO token.
  const adaptiveVideos = allAdaptive.filter((f) => (f.mimeType || '').startsWith('video/'));
  for (const f of adaptiveVideos) {
    const h = f.height || 0;
    if (h < 144) continue;
    const isMp4 = (f.mimeType || '').includes('video/mp4');
    const fps = f.fps || 30;
    const key = `v_${h}_${fps >= 50 ? '60' : '30'}`;
    const existing = videoByKey.get(key) || (fps < 50 ? videoByKey.get(`v_${h}`) : null);

    // Prefer MP4 (H.264/AV1) over WebM at same height/fps
    if (existing && existing.ext === 'mp4' && !isMp4) continue;
    if (existing && existing.ext === (isMp4 ? 'mp4' : 'webm') && (existing.bandwidth || 0) >= (f.bitrate || 0)) continue;

    const audio = isMp4 ? bestMp4Audio : bestWebmAudio;
    const vBytes = parseInt(f.contentLength || '0', 10) || (duration && f.bitrate ? Math.round((duration * f.bitrate) / 8) : 0);
    const aBytes = parseInt(audio?.contentLength || '0', 10) || (duration && audio?.bitrate ? Math.round((duration * audio.bitrate) / 8) : 0);

    videoByKey.set(key, {
      id: createId('fmt'),
      url: f.url,
      audioUrl: audio ? audio.url : null,
      height: h,
      width: f.width || 0,
      bandwidth: f.bitrate || 0,
      fps,
      codec: parseCodecLabel(f.mimeType),
      tier: qualityTier(h),
      label: resolutionToLabel(h, f.width),
      ext: isMp4 ? 'mp4' : 'webm',
      protocol: audio ? 'split' : 'direct',
      hasVideo: true,
      hasAudio: true,
      sizeBytes: vBytes + aBytes
    });
  }

  // 2. Progressive formats fallback (only when no adaptive format exists for that height)
  for (const f of allProgressive) {
    const h = f.height || 0;
    if (videoByKey.has(`v_${h}_30`) || videoByKey.has(`v_${h}_60`) || videoByKey.has(`v_${h}`)) continue;
    videoByKey.set(`v_${h}`, {
      id: createId('fmt'),
      url: f.url,
      audioUrl: null,
      height: h,
      width: f.width || 0,
      bandwidth: f.bitrate || 0,
      fps: f.fps || 0,
      codec: parseCodecLabel(f.mimeType),
      tier: qualityTier(h),
      label: resolutionToLabel(h, f.width),
      ext: 'mp4',
      protocol: 'direct',
      hasVideo: true,
      hasAudio: true,
      sizeBytes: parseInt(f.contentLength || '0', 10) || (duration && f.bitrate ? Math.round((duration * f.bitrate) / 8) : 0)
    });
  }

  // 3. HLS manifest fallback (e.g. live/IOS/Safari streams with full HD/4K variants)
  if (hlsManifestUrl && videoByKey.size <= 1) {
    try {
      const resp = await fetch(hlsManifestUrl, { credentials: 'include' });
      if (resp.ok) {
        const parsed = parseHlsManifest(await resp.text(), hlsManifestUrl);
        for (const v of parsed.variants || []) {
          const key = `v_${v.height}`;
          if (!videoByKey.has(key)) {
            videoByKey.set(key, {
              id: createId('fmt'),
              ...v,
              tier: qualityTier(v.height)
            });
          }
        }
      }
    } catch {
      // ignore
    }
  }

  const formats = Array.from(videoByKey.values()).sort(
    (a, b) => qualityRank(b.height, b.bandwidth, true) - qualityRank(a.height, a.bandwidth, true)
  );

  // 4. Audio formats: Real MP3 (320 / 192 / 128 kbps via @mediabunny/mp3-encoder) + M4A Original
  const audioSource = bestMp4Audio || bestWebmAudio || allProgressive[0] || null;
  if (audioSource) {
    const baseSize = parseInt(audioSource.contentLength || '0', 10) || 0;
    formats.push(
      {
        id: createId('fmt'),
        url: audioSource.url,
        audioUrl: null,
        height: 0,
        bandwidth: 320000,
        mp3Bitrate: 320000,
        codec: 'MP3',
        tier: 'Audio',
        label: 'MP3 · 320k',
        ext: 'mp3',
        protocol: 'mp3',
        hasVideo: false,
        hasAudio: true,
        sizeBytes: duration ? Math.round((duration * 320000) / 8) : baseSize
      },
      {
        id: createId('fmt'),
        url: audioSource.url,
        audioUrl: null,
        height: 0,
        bandwidth: 192000,
        mp3Bitrate: 192000,
        codec: 'MP3',
        tier: 'Audio',
        label: 'MP3 · 192k',
        ext: 'mp3',
        protocol: 'mp3',
        hasVideo: false,
        hasAudio: true,
        sizeBytes: duration ? Math.round((duration * 192000) / 8) : baseSize
      },
      {
        id: createId('fmt'),
        url: audioSource.url,
        audioUrl: null,
        height: 0,
        bandwidth: 128000,
        mp3Bitrate: 128000,
        codec: 'MP3',
        tier: 'Audio',
        label: 'MP3 · 128k',
        ext: 'mp3',
        protocol: 'mp3',
        hasVideo: false,
        hasAudio: true,
        sizeBytes: duration ? Math.round((duration * 128000) / 8) : baseSize
      }
    );

    if (bestMp4Audio) {
      formats.push({
        id: createId('fmt'),
        url: bestMp4Audio.url,
        audioUrl: null,
        height: 0,
        bandwidth: bestMp4Audio.bitrate || 128000,
        codec: parseCodecLabel(bestMp4Audio.mimeType) || 'AAC',
        tier: 'Original',
        label: 'M4A Original',
        ext: (bestMp4Audio.mimeType || '').includes('webm') ? 'webm' : 'm4a',
        protocol: 'direct',
        hasVideo: false,
        hasAudio: true,
        sizeBytes: parseInt(bestMp4Audio.contentLength || '0', 10) || (duration && bestMp4Audio.bitrate ? Math.round((duration * bestMp4Audio.bitrate) / 8) : 0)
      });
    }
  }

  if (formats.length === 0) return null;

  return {
    dedupKey: `youtube_${videoId}`,
    sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
    host: 'youtube.com',
    title: vd?.title || 'YouTube Video',
    thumbnail,
    duration,
    protocol: formats.some((f) => f.protocol === 'split') ? 'split' : 'direct',
    headers: {
      referer: 'https://www.youtube.com/',
      origin: 'https://www.youtube.com'
    },
    formats,
    subtitles: Array.from(captionMap.values()).slice(0, 8)
  };
}

/**
 * Fetch full SD -> 4K UHD formats for a YouTube videoId by querying alternative Innertube clients
 * and merging with any page-captured playerResponse.
 */
export async function fetchFullYoutubeMedia(videoId, pageResponse = null, playerJsUrl = '') {
  if (!videoId) return null;
  const collected = [];
  if (pageResponse) {
    collected.push(pageResponse);
    // If page-context response already carries direct adaptive URLs (e.g. ANDROID_VR / IOS from page-hook),
    // build immediately without stalling on Service Worker Innertube fetches.
    const adapt = pageResponse?.streamingData?.adaptiveFormats || [];
    const hasDirectVideo = adapt.some((f) => f.url && (f.mimeType || '').startsWith('video/'));
    const hasDirectAudio = adapt.some((f) => f.url && (f.mimeType || '').startsWith('audio/'));
    if (hasDirectVideo && hasDirectAudio) {
      const fast = await buildYoutubeMediaFromResponses(videoId, collected, playerJsUrl);
      if (fast) return fast;
    }
  }

  // Query Innertube clients in parallel — sequential 4×7s timeouts left the UI stuck on
  // "Scanning video qualities…" / "No videos detected" on slow Firefox temp-addon loads.
  const results = await Promise.all(
    INNERTUBE_CLIENTS.map((clientDef) => queryInnertubeClient(videoId, clientDef).catch(() => null))
  );
  for (const data of results) {
    if (data) collected.push(data);
  }

  return await buildYoutubeMediaFromResponses(videoId, collected, playerJsUrl);
}
