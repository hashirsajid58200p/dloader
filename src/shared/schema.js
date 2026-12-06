// Shared normalized schema & utility helpers for Dloader (designed for reuse in future mobile app)

export const DEFAULT_SETTINGS = {
  themeMode: 'dark',
  inlineButton: true,
  threads: 8,
  minSizeBytes: 512 * 1024 // 512 KB default to skip tiny ads & previews
};

export function createId(prefix = 'dl') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function formatBytes(bytes) {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  const decimals = idx >= 2 ? 1 : 0;
  return `${val.toFixed(decimals)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec) {
  if (!bytesPerSec || !Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatDuration(secs) {
  if (!secs || !Number.isFinite(secs) || secs <= 0) return '';
  const total = Math.floor(secs);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function sanitizeFilename(title, qualityLabel = '', ext = 'mp4') {
  const base = (title || 'video')
    .replace(/^\(\d+\)\s*/, '')
    .replace(/^[\[\(]\d+[\]\)]\s*/, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 88) || 'video';

  const cleanQuality = qualityLabel
    ? qualityLabel.replace(/[<>:"/\\|?*]/g, '').trim()
    : '';

  const cleanExt = (ext || 'mp4').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp4';
  const suffix = cleanQuality ? ` [${cleanQuality}]` : '';
  return `${base}${suffix}.${cleanExt}`;
}

export function qualityRank(height, bandwidth = 0, hasVideo = true) {
  if (!hasVideo) return -1000000 + (bandwidth || 0);
  return (height || 0) * 10000 + Math.floor((bandwidth || 0) / 1000);
}

export function resolutionToLabel(height, width) {
  const h = Number(height) || 0;
  if (h >= 2160) return '2160p 4K';
  if (h >= 1440) return '1440p';
  if (h >= 1080) return '1080p';
  if (h >= 720) return '720p';
  if (h >= 540) return '540p';
  if (h >= 480) return '480p';
  if (h >= 360) return '360p';
  if (h >= 240) return '240p';
  if (h > 0) return `${h}p`;
  if (width >= 1920) return '1080p';
  if (width >= 1280) return '720p';
  return 'Auto';
}

export function formatEta(secs) {
  if (!secs || !Number.isFinite(secs) || secs <= 0) return '';
  const total = Math.floor(secs);
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function getHostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function getRootDomain(hostname) {
  const clean = (hostname || '').toLowerCase().replace(/^www\./, '');
  const parts = clean.split('.').filter(Boolean);
  if (parts.length <= 2) return clean;
  // Handle common 2-level TLDs (co.uk, com.br, etc.)
  const lastTwo = parts.slice(-2).join('.');
  if (/^(co|com|org|net)\.[a-z]{2}$/.test(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

export function stripByteRangeParams(rawUrl) {
  try {
    const u = new URL(rawUrl);
    u.searchParams.delete('bytestart');
    u.searchParams.delete('byteend');
    u.searchParams.delete('range');
    return u.toString();
  } catch {
    return rawUrl;
  }
}

export function isIgnoredMediaUrl(url) {
  const lower = (url || '').toLowerCase();
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) return true;
  // Ignore common ad/tracking beacons & image sprites
  const blockedPatterns = [
    'doubleclick.net',
    'googlesyndication.com',
    'googleadservices.com',
    'google-analytics.com',
    'facebook.com/tr',
    '/ad/',
    '/ads/',
    'adservice.',
    'analytics.',
    'pixel.',
    'telemetry.'
  ];
  return blockedPatterns.some((p) => lower.includes(p));
}

export function guessExtFromContentType(contentType, url = '') {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('mpegurl') || url.toLowerCase().includes('.m3u8')) return 'mp4';
  if (ct.includes('dash+xml') || url.toLowerCase().includes('.mpd')) return 'mp4';
  if (ct.includes('video/webm') || url.toLowerCase().includes('.webm')) return 'webm';
  if (ct.includes('audio/mp4') || ct.includes('audio/aac') || url.toLowerCase().includes('.m4a')) return 'm4a';
  if (ct.includes('audio/mpeg') || url.toLowerCase().includes('.mp3')) return 'mp3';
  if (ct.includes('audio/webm') || ct.includes('audio/opus')) return 'webm';
  if (ct.includes('video/x-matroska') || url.toLowerCase().includes('.mkv')) return 'mkv';
  if (ct.includes('video/mp2t') || url.toLowerCase().includes('.ts')) return 'mp4';
  return 'mp4';
}
