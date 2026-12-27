// Shared normalized schema & utility helpers for Dloader (designed for reuse in future mobile app)

export const DEFAULT_SETTINGS = {
  themeMode: 'dark',
  inlineButton: false,
  uiDefaultsVersion: 2,
  skipAdVideos: true,
  companion_enabled: false,
  /** When true (default), recovered downloads auto-resume after reopen; user-paused jobs stay paused. */
  auto_resume_recovered: true,
  proxyUrl: '',
  threads: 4,
  maxParallelDownloads: 2,
  speedLimitBps: 0,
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

/**
 * Sanitize a user-entered custom filename before saving (strips path traversal & unsafe chars,
 * preserves a valid extension or appends `fallbackExt`).
 */
export function sanitizeCustomFilename(rawName, fallbackExt = 'mp4') {
  const safeExt = (fallbackExt || 'mp4').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp4';
  let cleaned = String(rawName || '')
    .replace(/\.\.+/g, ' ')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return `video.${safeExt}`;

  const extMatch = /\.([a-z0-9]{1,6})$/i.exec(cleaned);
  let ext = safeExt;
  if (extMatch) {
    ext = extMatch[1].toLowerCase();
    cleaned = cleaned.slice(0, -extMatch[0].length).trim();
  }

  cleaned = cleaned.replace(/^\.+|\.+$/g, '').trim().slice(0, 120) || 'video';
  return `${cleaned}.${ext}`;
}

export function qualityRank(height, bandwidth = 0, hasVideo = true, fps = 0, isConverted = false) {
  if (!hasVideo) {
    // Original audio ALWAYS sorts strictly ahead of converted (MP3) audio
    const base = isConverted ? -2000000 : -1000000;
    return base + Math.min(999999, Number(bandwidth) || 0);
  }
  const h = Number(height) || 0;
  const f = Number(fps) || 0;
  const bw = Number(bandwidth) || 0;
  return h * 1000000 + Math.round(f) * 1000 + Math.min(999, Math.floor(bw / 10000));
}

export function resolutionToLabel(height, width = 0) {
  const h = Math.round(Number(height) || 0);
  if (h >= 4320) return `${h}p 8K`;
  if (h >= 2160) return `${h}p 4K`;
  if (h > 0) return `${h}p`;
  const w = Math.round(Number(width) || 0);
  if (w >= 3840) return '2160p 4K';
  if (w >= 2560) return '1440p';
  if (w >= 1920) return '1080p';
  if (w >= 1280) return '720p';
  if (w >= 854) return '480p';
  if (w >= 640) return '360p';
  return 'Original';
}

export function parseFrameRate(raw) {
  if (raw == null || raw === '') return 0;
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 100) / 100 : 0;
  const s = String(raw).trim();
  const frac = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(s);
  if (frac) {
    const num = Number.parseFloat(frac[1]);
    const den = Number.parseFloat(frac[2]);
    if (den > 0 && Number.isFinite(num / den) && num > 0) {
      return Math.round((num / den) * 100) / 100;
    }
    return 0;
  }
  const n = Number.parseFloat(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}

export function formatFpsLabel(fps) {
  const n = Number(fps) || 0;
  if (!Number.isFinite(n) || n <= 0) return '';
  return `${Math.round(n)}fps`;
}

export function formatCodecLabel(codecs = '', mime = '', kind = 'auto') {
  const low = `${String(codecs || '')} ${String(mime || '')}`.toLowerCase();
  const videoCodec =
    low.includes('av01') || low.includes('av1')
      ? 'AV1'
      : low.includes('vp09') || low.includes('vp9')
        ? 'VP9'
        : low.includes('vp08') || low.includes('vp8')
          ? 'VP8'
          : low.includes('hev1') || low.includes('hvc1') || low.includes('hevc') || low.includes('h.265')
            ? 'H.265'
            : low.includes('avc1') || low.includes('avc3') || low.includes('h264') || low.includes('h.264')
              ? 'H.264'
              : low.includes('theora')
                ? 'Theora'
                : '';
  const audioCodec =
    low.includes('opus')
      ? 'Opus'
      : low.includes('mp4a') || low.includes('aac')
        ? 'AAC'
        : low.includes('vorbis')
          ? 'Vorbis'
          : low.includes('ec-3') || low.includes('ec3')
            ? 'EC-3'
            : low.includes('ac-3') || low.includes('ac3')
              ? 'AC-3'
              : low.includes('flac')
                ? 'FLAC'
                : low.includes('mp3') || low.includes('audio/mpeg')
                  ? 'MP3'
                  : '';

  if (kind === 'video') return videoCodec;
  if (kind === 'audio') return audioCodec;
  return videoCodec || audioCodec || '';
}

export function formatBitrateKbps(bps) {
  const n = Number(bps) || 0;
  if (!Number.isFinite(n) || n <= 0) return '';
  return `${Math.round(n / 1000)}k`;
}

export function isConvertedAudioFormat(fmt) {
  if (!fmt) return false;
  if (fmt.isConverted === true) return true;
  return fmt.protocol === 'mp3' || fmt.protocol === 'native_mp3';
}

const STANDARD_MP3_TIERS = [320000, 192000, 128000, 96000, 64000];

/**
 * Build converted MP3 format options that NEVER exceed the source audio bitrate.
 * When source bitrate is unknown (0), caps conservatively at 128 kbps.
 */
export function buildConvertedMp3Formats(source, { duration = 0, maxOptions = 2 } = {}) {
  if (!source) return [];
  const srcUrl = source.audioUrl || source.url;
  if (!srcUrl) return [];

  const sourceBitrate = Number(source.audioBitrate || source.bitrate || source.bandwidth || 0) || 0;
  let tiers;
  if (sourceBitrate > 0) {
    // Allow small 8 kbps framing tolerance (e.g. 129.8k AAC allows 128k MP3, never 192k or 320k)
    tiers = STANDARD_MP3_TIERS.filter((t) => t <= sourceBitrate + 8000);
    if (tiers.length === 0) tiers = [64000];
  } else {
    // Unknown source audio bitrate — do not guess high bitrates like 192k/320k
    tiers = [128000];
  }

  return tiers.slice(0, Math.max(1, maxOptions)).map((tier) => {
    const kbps = Math.round(tier / 1000);
    return {
      id: createId('fmt'),
      url: srcUrl,
      audioUrl: null,
      height: 0,
      width: 0,
      bandwidth: tier,
      mp3Bitrate: tier,
      codec: 'MP3',
      tier: 'Converted',
      label: `MP3 · ${kbps}k (Converted)`,
      ext: 'mp3',
      protocol: 'mp3',
      isOriginal: false,
      isConverted: true,
      hasVideo: false,
      hasAudio: true,
      sizeBytes: 0,
      estimatedBytes: duration > 0 ? Math.round((duration * tier) / 8) : 0
    };
  });
}

export function formatQualityMeta(fmt) {
  if (!fmt) return '';
  const parts = [];
  const extUpper = (fmt.ext || (fmt.hasVideo === false ? 'm4a' : 'mp4')).toUpperCase();
  const codec = fmt.codec || formatCodecLabel(fmt.codecs || '', fmt.mime || '', fmt.hasVideo === false ? 'audio' : 'video');
  parts.push(extUpper);
  if (codec && codec.toUpperCase() !== extUpper) {
    parts.push(codec);
  }
  if (fmt.hasVideo !== false) {
    const fpsStr = formatFpsLabel(fmt.fps);
    if (fpsStr) parts.push(fpsStr);
  } else {
    const isConv = isConvertedAudioFormat(fmt);
    if (isConv) {
      if (!/converted/i.test(fmt.label || '')) parts.push('Converted');
    } else if (fmt.isOriginal || fmt.tier === 'Original') {
      if (!/original/i.test(fmt.label || '')) parts.push('Original');
    }
    const kbps = formatBitrateKbps(fmt.mp3Bitrate || fmt.bandwidth);
    if (kbps && !(fmt.label || '').toLowerCase().includes(kbps.toLowerCase())) {
      parts.push(kbps);
    }
  }
  const exactBytes = Number(fmt.sizeBytes) || 0;
  const estBytes = Number(fmt.estimatedBytes) || 0;
  if (exactBytes > 0) {
    parts.push(formatBytes(exactBytes));
  } else if (estBytes > 0) {
    parts.push(`~${formatBytes(estBytes)}`);
  }
  return parts.filter(Boolean).join(' · ');
}

export function sortMediaFormats(list) {
  return [...(list || [])].sort(
    (a, b) =>
      qualityRank(b.height, b.bandwidth, b.hasVideo !== false, b.fps || 0, isConvertedAudioFormat(b)) -
      qualityRank(a.height, a.bandwidth, a.hasVideo !== false, a.fps || 0, isConvertedAudioFormat(a))
  );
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

export function isIgnoredMediaUrl(url, skipAdVideos = true) {
  const lower = (url || '').toLowerCase();
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) return true;
  // Always skip pure telemetry/tracking beacons
  const trackingPatterns = [
    'google-analytics.com',
    'facebook.com/tr',
    'analytics.',
    'pixel.',
    'telemetry.'
  ];
  if (trackingPatterns.some((p) => lower.includes(p))) return true;
  if (!skipAdVideos) return false;

  // Video ad networks, VAST/VPAID, pre-roll & outstream ad streams
  const adPatterns = [
    'doubleclick.net',
    'googlesyndication.com',
    'googleadservices.com',
    'imasdk.googleapis.com',
    'exoclick.com',
    'exosrv.com',
    'trafficjunky.',
    'trafficstars.',
    'tsyndicate.com',
    'juicyads.com',
    'adserver.',
    'adservice.',
    'adnxs.com',
    'spotxchange.com',
    'springserve.com',
    'innovid.com',
    'teads.tv',
    'taboola.com',
    'outbrain.com',
    'mgid.com',
    'vpaid',
    'preroll',
    'pre-roll',
    'midroll',
    'outstream',
    '/vast',
    '/ad/',
    '/ads/',
    'ad_break',
    'adunit',
    'pubmatic.com',
    'rubiconproject.com',
    'openx.net',
    'amazon-adsystem.com',
    'criteo.com',
    'fwmrm.net',
    'freewheel.tv',
    'doubleverify.com',
    'moatads.com',
    'adsystem.',
    'oad=',
    'adformat=',
    'ctier=l',
    '/bumper',
    'blank.mp4',
    'spacer.mp4',
    'pixel.mp4'
  ];
  return adPatterns.some((p) => lower.includes(p));
}

export function buildThumbnailOptions(media) {
  if (!media) return [];
  const rawThumb = media.thumbnail || '';
  const srcUrl = media.sourceUrl || '';

  // YouTube videos get crisp Max Res (1280x720) + HD (480x360) options
  const ytMatch = /(?:youtube\.com\/(?:watch\?.*v=|shorts\/|embed\/)|youtu\.be\/|i\.ytimg\.com\/vi\/)([a-zA-Z0-9_-]{11})/.exec(
    `${srcUrl} ${rawThumb}`
  );
  if (ytMatch) {
    const vid = ytMatch[1];
    return [
      { label: 'Max Res', meta: 'JPG · 1280×720', ext: 'jpg', url: `https://i.ytimg.com/vi/${vid}/maxresdefault.jpg`, fallbackUrl: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` },
      { label: 'Standard HD', meta: 'JPG · 480×360', ext: 'jpg', url: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` }
    ];
  }

  if (!rawThumb) return [];
  if (rawThumb.startsWith('data:image/')) {
    return [{ label: 'Video Frame', meta: 'JPG · Frame capture', ext: 'jpg', url: rawThumb }];
  }
  const cleanUrl = rawThumb.startsWith('//') ? `https:${rawThumb}` : rawThumb;
  if (!cleanUrl.startsWith('http://') && !cleanUrl.startsWith('https://')) return [];
  const extMatch = /\.(jpe?g|png|webp)(?:[?#]|$)/i.exec(cleanUrl);
  const ext = extMatch ? extMatch[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
  return [
    { label: 'Cover Image', meta: `${ext.toUpperCase()} · Original`, ext, url: cleanUrl }
  ];
}

export function guessExtFromContentType(contentType, url = '') {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('mpegurl') || url.toLowerCase().includes('.m3u8')) return 'mp4';
  if (ct.includes('dash+xml') || url.toLowerCase().includes('.mpd')) return 'mp4';
  if (ct.includes('video/webm') || url.toLowerCase().includes('.webm')) return 'webm';
  if (ct.includes('video/ogg') || ct.includes('audio/ogg') || /\.(ogg|ogv)(?:[?#]|$)/i.test(url)) return 'ogg';
  if (ct.includes('video/quicktime') || /\.mov(?:[?#]|$)/i.test(url)) return 'mov';
  if (ct.includes('audio/mp4') || ct.includes('audio/aac') || url.toLowerCase().includes('.m4a')) return 'm4a';
  if (ct.includes('audio/mpeg') || url.toLowerCase().includes('.mp3')) return 'mp3';
  if (ct.includes('audio/webm') || ct.includes('audio/opus')) return 'webm';
  if (ct.includes('video/x-matroska') || url.toLowerCase().includes('.mkv')) return 'mkv';
  if (ct.includes('video/mp2t') || url.toLowerCase().includes('.ts')) return 'mp4';
  return 'mp4';
}
