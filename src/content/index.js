// Dloader Isolated-World Content Script
// - Strict open-video gating (hides on homepage, hover previews, and YouTube ads)
// - Bridges MAIN-world page-hook payloads to background
// - Renders standalone floating Dloader Mascot + in-page Video (SD->4K UHD) / Audio (MP3/M4A) / Subs picker

import { STORAGE_KEYS } from '../shared/constants.js';
import {
  DEFAULT_SETTINGS,
  buildThumbnailOptions,
  createId,
  formatQualityMeta,
  formatSpeed,
  isIgnoredMediaUrl,
  resolutionToLabel
} from '../shared/schema.js';
import {
  normalizeRouteUrl,
  shouldClearOnRouteChange,
  validatePageWindowMessage
} from '../shared/message-guard.js';

(function () {
  if (window.__dloaderContentLoaded) return;
  window.__dloaderContentLoaded = true;

  let inlineButtonEnabled = DEFAULT_SETTINGS.inlineButton;
  let skipAdVideos = DEFAULT_SETTINGS.skipAdVideos;
  let dismissedForUrl = '';
  let activeHost = null;
  let activeShadow = null;
  let activeVideo = null;
  let adObserver = null;
  let popoverOpen = false;
  let popoverTab = 'video';
  let currentMedia = null;
  let activeJobId = null;

  function isContextValid() {
    return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id);
  }

  function safeSendMessage(payload) {
    if (!isContextValid()) return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          if (chrome.runtime.lastError) resolve(null);
          else resolve(resp || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  // ----- Strict Open-Video & Ad Gating -----

  function isYoutubeHost() {
    if (typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__) return false;
    return window.location.hostname.includes('youtube.com');
  }

  function isYoutubeOpenVideoPage() {
    if (typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__) return true;
    if (!isYoutubeHost()) return true;
    const p = window.location.pathname;
    return p.startsWith('/watch') || p.startsWith('/shorts/');
  }

  function isYoutubeAdPlaying() {
    if (typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__) return false;
    if (!isYoutubeHost()) return false;
    const player = document.querySelector('.html5-video-player');
    if (!player) return false;
    return player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');
  }

  function getAllVideos() {
    const videos = Array.from(document.querySelectorAll('video'));
    try {
      const hosts = document.querySelectorAll(
        '[class*="player"], [id*="player"], media-controller, media-theme, media-player, video-js'
      );
      for (const el of hosts) {
        if (el.shadowRoot) {
          videos.push(...el.shadowRoot.querySelectorAll('video'));
        }
      }
    } catch {
      // ignore restricted shadow roots
    }
    return Array.from(new Set(videos));
  }

  const AD_TOKEN_RE = /(?:^|[^a-z])(ad|ads|advert|advertisement|sponsor|sponsored|promo|preroll|pre-roll|midroll|outstream|vast|vpaid|ima|exoclick|trafficjunky|trafficstars|tsyndicate|juicyads|doubleclick|googlesyndication|adserver|adunit|banner)(?:$|[^a-z])/i;

  function isLikelyAdVideo(v) {
    if (!skipAdVideos) return false;
    const src = v.currentSrc || v.src || '';
    if (src && isIgnoredMediaUrl(src, true)) return true;

    const dur = v.duration;
    if (Number.isFinite(dur) && dur > 0 && dur < 5) {
      return true;
    }
    if (Number.isFinite(dur) && dur > 0 && dur <= 35 && (v.muted || v.loop || v.autoplay)) {
      return true;
    }
    // Skip tiny invisible/decorative icon or tracking <video> elements
    if (v.videoWidth > 0 && v.videoHeight > 0 && (v.videoWidth < 160 || v.videoHeight < 90)) {
      return true;
    }
    const rect = v.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && rect.width < 120 && rect.height < 90) {
      return true;
    }

    // Inspect video + up to 5 parent containers for ad markers
    let node = v;
    for (let depth = 0; depth < 6 && node && node !== document.body; depth++) {
      const sig = `${node.id || ''} ${typeof node.className === 'string' ? node.className : ''} ${node.getAttribute?.('aria-label') || ''} ${node.getAttribute?.('data-ad') || ''}`;
      if (sig.trim() && AD_TOKEN_RE.test(sig)) return true;
      node = node.parentElement;
    }
    return false;
  }

  function isRealOpenVideo(v) {
    if (!v || !document.contains(v)) return false;
    const rect = v.getBoundingClientRect();
    if (rect.width < 280 || rect.height < 160) return false;
    if (rect.bottom <= 20 || rect.top >= window.innerHeight - 20) return false;

    if (isYoutubeHost()) {
      if (!isYoutubeOpenVideoPage()) return false;
      if (skipAdVideos && isYoutubeAdPlaying()) return false;
      return v.classList.contains('html5-main-video') || rect.width >= 320;
    }

    if (isLikelyAdVideo(v)) return false;

    // General sites: allow buffering/readyState >= 1 or explicit media/poster so mascot mounts immediately
    const hasSource = Boolean(
      v.currentSrc ||
      v.src ||
      v.poster ||
      v.querySelector('source[src]')
    );
    if (!hasSource && v.readyState < 1) return false;

    const dur = v.duration;
    if (skipAdVideos && Number.isFinite(dur) && dur > 0 && dur < 5) return false;
    return true;
  }

  function scoreVideo(v) {
    const rect = v.getBoundingClientRect();
    const duration = Number.isFinite(v.duration) ? v.duration : 0;
    let score = rect.width * rect.height;
    if (!v.paused && !v.ended) score += 800000;
    if (duration > 35) score += 1000000 + duration * 100;
    if (v.currentTime > 0) score += 100000;
    if (v.classList.contains('html5-main-video')) score += 10000000;
    return score;
  }

  function findBestOpenVideo() {
    if (!isYoutubeOpenVideoPage()) return null;
    if (skipAdVideos && isYoutubeAdPlaying()) return null;
    const candidates = getAllVideos().filter(isRealOpenVideo);
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => scoreVideo(b) - scoreVideo(a));
    return candidates[0];
  }

  function resolveMediaUrl(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('data:image/gif')) return '';
    if (trimmed.startsWith('data:image/')) return trimmed;
    try {
      const abs = new URL(trimmed, window.location.href).href;
      return abs.startsWith('http://') || abs.startsWith('https://') ? abs : '';
    } catch {
      return '';
    }
  }

  function getCleanTitle() {
    if (!(typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__) && isYoutubeHost()) {
      const h1 = document.querySelector('ytd-watch-metadata h1, h1.ytd-video-primary-info-renderer');
      if (h1?.textContent?.trim()) return h1.textContent.trim();
    }
    const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content');
    const h1Title = document.querySelector('main h1, article h1, h1.title, h1')?.textContent?.trim();
    const raw = (ogTitle || h1Title || document.title || 'Video').trim();
    if (!(typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__)) {
      return raw.replace(/^\(\d+\)\s*/, '').replace(/\s*[-|•]\s*YouTube$/i, '').trim() || 'Video';
    }
    return raw.replace(/^\(\d+\)\s*/, '').trim() || 'Video';
  }

  function getJsonLdThumbnail() {
    const scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const s of scripts) {
      try {
        const parsed = JSON.parse(s.textContent || '');
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          const t = item?.thumbnailUrl || item?.thumbnail?.contentUrl || item?.image;
          const candidate = Array.isArray(t) ? t[0] : (typeof t === 'object' ? t?.url : t);
          const resolved = resolveMediaUrl(candidate);
          if (resolved) return resolved;
        }
      } catch {
        // ignore invalid JSON-LD
      }
    }
    return '';
  }

  function getThumbnail(video) {
    if (!(typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__) && isYoutubeHost()) {
      const u = new URL(window.location.href);
      const vid = u.pathname.startsWith('/shorts/') ? u.pathname.split('/')[2] : u.searchParams.get('v');
      if (vid) return `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
    }
    const metaSelectors = [
      'meta[property="og:image"]',
      'meta[property="og:image:secure_url"]',
      'meta[name="twitter:image"]',
      'meta[property="twitter:image"]',
      'meta[itemprop="thumbnailUrl"]',
      'link[rel="image_src"]'
    ];
    for (const sel of metaSelectors) {
      const el = document.querySelector(sel);
      const raw = el?.getAttribute('content') || el?.getAttribute('href');
      const resolved = resolveMediaUrl(raw);
      if (resolved) return resolved;
    }

    const ldThumb = getJsonLdThumbnail();
    if (ldThumb) return ldThumb;

    const posterRaw = video?.poster || video?.getAttribute?.('poster') || video?.getAttribute?.('data-poster');
    const posterUrl = resolveMediaUrl(posterRaw);
    if (posterUrl) return posterUrl;

    // Check player container poster image or CSS background-image
    if (video?.parentElement) {
      const container = video.closest('[class*="player"], [id*="player"], [class*="video"]') || video.parentElement;
      const posterImg = container?.querySelector('img[class*="poster"], img[class*="thumb"], .vjs-poster img');
      const pSrc = resolveMediaUrl(posterImg?.currentSrc || posterImg?.src || posterImg?.getAttribute?.('data-src'));
      if (pSrc) return pSrc;
      const bgPoster = container?.querySelector('[class*="poster"]');
      if (bgPoster) {
        const bg = getComputedStyle(bgPoster).backgroundImage || '';
        const m = /url\(["']?([^"')]+)["']?\)/.exec(bg);
        const bgUrl = resolveMediaUrl(m?.[1]);
        if (bgUrl) return bgUrl;
      }
    }

    // Last resort: capture live same-origin video frame via canvas
    if (video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = Math.round((video.videoHeight / video.videoWidth) * 320) || 180;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
        if (dataUrl && dataUrl.length > 1000) return dataUrl;
      } catch {
        // cross-origin canvas tainted; skip cleanly
      }
    }
    return '';
  }

  function collectSubtitles(videos) {
    const subs = [];
    const seen = new Set();
    for (const v of videos) {
      for (const t of v.querySelectorAll('track[src]')) {
        const kind = (t.kind || 'subtitles').toLowerCase();
        if (kind !== 'subtitles' && kind !== 'captions') continue;
        if (!t.src || !t.src.startsWith('http') || seen.has(t.src)) continue;
        seen.add(t.src);
        subs.push({ url: t.src, label: t.label || t.srclang || 'Subtitles', lang: t.srclang || '' });
      }
    }
    return subs;
  }

  function reportDirectDomVideos(videos, meta) {
    if (isYoutubeHost()) return; // YouTube uses dedicated multi-client Innertube + cipher extractor
    for (const v of videos) {
      const isDrm = Boolean(v.mediaKeys);
      const candidates = [];
      if (v.currentSrc && v.currentSrc.startsWith('http')) candidates.push(v.currentSrc);
      if (v.src && v.src.startsWith('http')) candidates.push(v.src);
      v.querySelectorAll('source[src]').forEach((s) => {
        if (s.src && s.src.startsWith('http')) candidates.push(s.src);
      });

      const unique = Array.from(new Set(candidates)).sort((a, b) => {
        const rank = (u) => {
          const l = u.toLowerCase();
          if (l.includes('.m3u8')) return 0;
          if (/\.mp4(?:[?#]|$)/.test(l)) return 1;
          if (/\.webm(?:[?#]|$)/.test(l)) return 2;
          if (/\.m4v(?:[?#]|$)/.test(l)) return 3;
          if (/\.(ogg|ogv)(?:[?#]|$)/.test(l)) return 5;
          return 4;
        };
        return rank(a) - rank(b);
      });
      if (unique.length === 0 && !isDrm) continue;

      const h = v.videoHeight || 0;
      const w = v.videoWidth || 0;
      const formats = unique.map((u) => {
        const lower = u.toLowerCase();
        const isHls = lower.includes('.m3u8');
        const ext = isHls
          ? 'mp4'
          : /\.webm(?:[?#]|$)/.test(lower)
            ? 'webm'
            : /\.(ogg|ogv)(?:[?#]|$)/.test(lower)
              ? 'ogg'
              : /\.mkv(?:[?#]|$)/.test(lower)
                ? 'mkv'
                : /\.mov(?:[?#]|$)/.test(lower)
                  ? 'mov'
                  : 'mp4';
        return {
          id: createId('fmt'),
          url: u,
          height: h,
          width: w,
          tier: h >= 2160 ? '4K UHD' : h >= 1440 ? '2K QHD' : h >= 1080 ? 'FHD' : h >= 720 ? 'HD' : h > 0 ? 'SD' : '',
          label: h ? resolutionToLabel(h, w) : (isHls ? 'HLS' : ext.toUpperCase()),
          ext,
          protocol: isHls ? 'hls' : 'direct',
          hasVideo: true,
          hasAudio: true
        };
      });

      safeSendMessage({
        action: 'REPORT_PLATFORM_MEDIA',
        media: {
          dedupKey: unique[0] ? `dom_${unique[0].split('?')[0]}` : `dom_drm_${window.location.href}`,
          sourceUrl: unique[0] || window.location.href,
          host: window.location.hostname.replace(/^www\./, ''),
          title: meta.title,
          thumbnail: meta.thumbnail,
          duration: Number.isFinite(v.duration) ? v.duration : 0,
          protocol: formats[0]?.protocol || 'direct',
          isDrm,
          headers: { referer: window.location.href, origin: window.location.origin },
          formats,
          subtitles: meta.subtitles
        }
      });
    }
  }

  /**
   * Standards-based Schema.org VideoObject (`contentUrl`) and OpenGraph (`og:video`) discovery
   * for open-standards video pages whose player does not auto-play on load (e.g. PeerTube, Internet Archive).
   */
  function reportStandardPageMetadataMedia(meta) {
    if (isYoutubeHost() || window.top !== window) return;
    const urls = [];
    const seen = new Set();
    const DIRECT_MEDIA_RE = /\.(mp4|webm|m4v|ogv|ogg|m3u8|mpd)(?:[?#]|$)/i;

    const pushUrl = (raw) => {
      const resolved = resolveMediaUrl(raw);
      if (!resolved || !resolved.startsWith('http')) return;
      if (!DIRECT_MEDIA_RE.test(resolved)) return;
      if (isIgnoredMediaUrl(resolved, skipAdVideos)) return;
      if (seen.has(resolved)) return;
      seen.add(resolved);
      urls.push(resolved);
    };

    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const parsed = JSON.parse(s.textContent || '');
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          const typeStr = String(item?.['@type'] || '');
          if (!/VideoObject/i.test(typeStr)) continue;
          if (typeof item.contentUrl === 'string') pushUrl(item.contentUrl);
          if (Array.isArray(item.encoding)) {
            for (const enc of item.encoding) {
              if (typeof enc?.contentUrl === 'string') pushUrl(enc.contentUrl);
            }
          }
        }
      } catch {
        // ignore invalid JSON-LD
      }
    }

    for (const sel of ['meta[property="og:video:secure_url"]', 'meta[property="og:video:url"]', 'meta[property="og:video"]']) {
      for (const el of document.querySelectorAll(sel)) {
        pushUrl(el.getAttribute('content') || '');
      }
    }

    if (urls.length === 0) return;

    const formats = urls.slice(0, 8).map((u) => {
      const lower = u.toLowerCase();
      const isHls = lower.includes('.m3u8');
      const isDash = lower.includes('.mpd');
      const ext = isHls || isDash
        ? 'mp4'
        : /\.webm(?:[?#]|$)/.test(lower)
          ? 'webm'
          : /\.(ogg|ogv)(?:[?#]|$)/.test(lower)
            ? 'ogg'
            : 'mp4';
      const hm = /(?:^|[_x/-])(2160|1440|1080|720|540|480|360|240)p?(?:[_./&-]|$)/i.exec(u);
      const h = hm ? Number.parseInt(hm[1], 10) : 0;
      return {
        id: createId('fmt'),
        url: u,
        height: h,
        width: 0,
        label: h ? resolutionToLabel(h) : (isHls ? 'HLS' : isDash ? 'DASH' : ext.toUpperCase()),
        ext,
        protocol: isHls ? 'hls' : isDash ? 'dash' : 'direct',
        hasVideo: true,
        hasAudio: true
      };
    });

    safeSendMessage({
      action: 'REPORT_PLATFORM_MEDIA',
      media: {
        dedupKey: `meta_${urls[0].split('?')[0]}`,
        sourceUrl: window.location.href,
        host: window.location.hostname.replace(/^www\./, ''),
        title: meta.title || getCleanTitle(),
        thumbnail: meta.thumbnail,
        duration: meta.duration || 0,
        protocol: formats[0].protocol,
        isDrm: Boolean(meta.isDrm),
        headers: { referer: window.location.href, origin: window.location.origin },
        formats,
        subtitles: meta.subtitles || []
      }
    });
  }

  // ----- Standalone Floating Mascot + In-Page Format Picker Popover (Shadow DOM) -----

  function removeFloatingWidget() {
    popoverOpen = false;
    if (activeHost) {
      activeHost.remove();
      activeHost = null;
      activeShadow = null;
      activeVideo = null;
    }
  }

  function positionFloatingWidget() {
    if (!activeHost || !activeVideo) return;
    if (!document.contains(activeVideo) || !isRealOpenVideo(activeVideo)) {
      activeHost.style.display = 'none';
      return;
    }
    const rect = activeVideo.getBoundingClientRect();
    activeHost.style.display = 'block';
    // Keep cleanly inside the top-right corner of the video player (below YouTube's 56px sticky navbar)
    const minTop = isYoutubeHost() ? 68 : 12;
    const top = Math.max(minTop, rect.top + 12);
    const right = Math.max(12, window.innerWidth - rect.right + 12);
    activeHost.style.top = `${top}px`;
    activeHost.style.right = `${right}px`;

    // Clamp popover width & height so it never clips inside narrow streaming iframes
    const pop = activeShadow?.getElementById('dl-popover');
    if (pop) {
      pop.style.width = `${Math.max(260, Math.min(356, window.innerWidth - right - 12))}px`;
      const body = activeShadow.getElementById('dl-pop-body');
      if (body) {
        body.style.maxHeight = `${Math.max(140, Math.min(260, window.innerHeight - top - 165))}px`;
      }
    }
  }

  function setMascotCaption(text, accent = false) {
    if (!activeShadow) return;
    const cap = activeShadow.getElementById('dl-caption');
    if (!cap) return;
    cap.textContent = text;
    cap.classList.toggle('active', accent);
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function createSvgIcon(kind) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', kind === 'check' ? '2.2' : '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    const add = (tag, attrs) => {
      const el = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      svg.appendChild(el);
    };

    if (kind === 'download') {
      add('path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' });
      add('polyline', { points: '7 10 12 15 17 10' });
      add('line', { x1: '12', y1: '15', x2: '12', y2: '3' });
    } else if (kind === 'check') {
      add('polyline', { points: '20 6 9 17 4 12' });
    } else if (kind === 'close') {
      add('line', { x1: '18', y1: '6', x2: '6', y2: '18' });
      add('line', { x1: '6', y1: '6', x2: '18', y2: '18' });
    }
    return svg;
  }

  function createEmptyMessage(text) {
    const div = document.createElement('div');
    div.className = 'empty-msg';
    div.textContent = text;
    return div;
  }

  function createDrmNotice() {
    const box = document.createElement('div');
    box.className = 'drm-box';
    const img = document.createElement('img');
    img.src = chrome.runtime.getURL('images/mascot-error.png');
    img.alt = '';
    const textWrap = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'drm-title';
    title.textContent = 'DRM protected';
    const sub = document.createElement('div');
    sub.className = 'drm-sub';
    sub.textContent = 'Encrypted stream cannot be downloaded';
    textWrap.append(title, sub);
    box.append(img, textWrap);
    return box;
  }

  function renderPopoverContent() {
    if (!activeShadow) return;
    const panel = activeShadow.getElementById('dl-popover');
    if (!panel) return;
    panel.classList.toggle('open', popoverOpen);
    if (!popoverOpen) return;

    const titleEl = activeShadow.getElementById('dl-pop-title');
    const bestBtn = activeShadow.getElementById('dl-best-btn');
    const subsTabBtn = activeShadow.getElementById('dl-tab-subs');
    const thumbTabBtn = activeShadow.getElementById('dl-tab-thumb');
    const bodyEl = activeShadow.getElementById('dl-pop-body');

    // Sync active tab visual
    activeShadow.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === popoverTab);
    });

    if (!currentMedia) {
      titleEl.textContent = getCleanTitle();
      bestBtn.style.display = 'none';
      subsTabBtn.style.display = 'none';
      if (thumbTabBtn) thumbTabBtn.style.display = 'none';
      bodyEl.replaceChildren(createEmptyMessage('Scanning video qualities…'));
      return;
    }

    titleEl.textContent = currentMedia.title || getCleanTitle();

    if (currentMedia.isDrm && (!currentMedia.formats || currentMedia.formats.length === 0)) {
      bestBtn.style.display = 'none';
      subsTabBtn.style.display = 'none';
      if (thumbTabBtn) thumbTabBtn.style.display = 'none';
      bodyEl.replaceChildren(createDrmNotice());
      return;
    }

    const formats = currentMedia.formats || [];
    const videoFormats = formats.filter((f) => f.hasVideo !== false);
    const audioFormats = formats.filter((f) => f.hasVideo === false);
    const subs = currentMedia.subtitles || [];
    const thumbOpts = buildThumbnailOptions(currentMedia);

    subsTabBtn.style.display = subs.length > 0 ? 'inline-flex' : 'none';
    if (thumbTabBtn) thumbTabBtn.style.display = thumbOpts.length > 0 ? 'inline-flex' : 'none';
    if (popoverTab === 'subs' && subs.length === 0) popoverTab = 'video';
    if (popoverTab === 'thumb' && thumbOpts.length === 0) popoverTab = 'video';

    bestBtn.style.display = videoFormats.length > 0 ? 'inline-flex' : 'none';
    if (videoFormats.length > 0) {
      const lbl = document.createElement('span');
      lbl.className = 'btn-lbl';
      lbl.textContent = `Best ${videoFormats[0].label || 'MP4'}`;
      bestBtn.replaceChildren(createSvgIcon('download'), lbl);
      bestBtn.onclick = (e) => {
        if (!e?.isTrusted) return;
        triggerFormatDownload(currentMedia, videoFormats[0]);
      };
    }

    bodyEl.replaceChildren();

    if (popoverTab === 'video') {
      if (videoFormats.length === 0) {
        bodyEl.replaceChildren(createEmptyMessage('No video qualities found'));
        return;
      }
      for (const fmt of videoFormats) {
        bodyEl.appendChild(createFormatRow(currentMedia, fmt));
      }
    } else if (popoverTab === 'audio') {
      if (audioFormats.length === 0) {
        bodyEl.replaceChildren(createEmptyMessage('No audio tracks found'));
        return;
      }
      for (const fmt of audioFormats) {
        bodyEl.appendChild(createFormatRow(currentMedia, fmt));
      }
    } else if (popoverTab === 'subs') {
      for (const sub of subs) {
        const row = document.createElement('div');
        row.className = 'fmt-row';

        const left = document.createElement('div');
        left.className = 'fmt-left';
        const lbl = document.createElement('span');
        lbl.className = 'fmt-label';
        lbl.textContent = sub.label || sub.lang || 'Subtitles';
        const meta = document.createElement('span');
        meta.className = 'fmt-meta';
        meta.textContent = sub.url.toLowerCase().includes('.srt') ? 'SRT' : 'VTT';
        left.append(lbl, meta);

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'fmt-btn';
        btn.title = `Download ${sub.label || 'subtitles'}`;
        btn.setAttribute('aria-label', btn.title);
        btn.replaceChildren(createSvgIcon('download'));
        btn.addEventListener('click', async (e) => {
          if (!e.isTrusted) return;
          await safeSendMessage({ action: 'DOWNLOAD_SUBTITLE', title: currentMedia.title, subtitle: sub });
          btn.replaceChildren(createSvgIcon('check'));
          setTimeout(() => { btn.replaceChildren(createSvgIcon('download')); }, 1500);
        });

        row.append(left, btn);
        bodyEl.appendChild(row);
      }
    } else if (popoverTab === 'thumb') {
      for (const thumb of thumbOpts) {
        const row = document.createElement('div');
        row.className = 'fmt-row';

        const left = document.createElement('div');
        left.className = 'fmt-left';
        const lbl = document.createElement('span');
        lbl.className = 'fmt-label';
        lbl.style.width = 'auto';
        lbl.textContent = thumb.label;
        const meta = document.createElement('span');
        meta.className = 'fmt-meta';
        meta.textContent = thumb.meta;
        left.append(lbl, meta);

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'fmt-btn';
        btn.title = `Download ${thumb.label} thumbnail`;
        btn.setAttribute('aria-label', btn.title);
        btn.replaceChildren(createSvgIcon('download'));
        btn.addEventListener('click', async (e) => {
          if (!e.isTrusted) return;
          await safeSendMessage({
            action: 'DOWNLOAD_THUMBNAIL',
            title: currentMedia.title,
            thumbnail: thumb,
            headers: { referer: window.location.href, origin: window.location.origin }
          });
          btn.replaceChildren(createSvgIcon('check'));
          setTimeout(() => { btn.replaceChildren(createSvgIcon('download')); }, 1500);
        });

        row.append(left, btn);
        bodyEl.appendChild(row);
      }
    }
  }

  function createFormatRow(media, fmt) {
    const row = document.createElement('div');
    row.className = 'fmt-row';

    const left = document.createElement('div');
    left.className = 'fmt-left';

    const label = document.createElement('span');
    label.className = 'fmt-label';
    label.textContent = fmt.label || 'Original';
    left.appendChild(label);

    const meta = document.createElement('span');
    meta.className = 'fmt-meta';
    meta.textContent = formatQualityMeta(fmt);
    left.appendChild(meta);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fmt-btn';
    btn.title = `Download ${fmt.label || 'video'}`;
    btn.setAttribute('aria-label', btn.title);
    btn.replaceChildren(createSvgIcon('download'));
    btn.addEventListener('click', (e) => {
      if (!e.isTrusted) return;
      triggerFormatDownload(media, fmt);
    });

    row.append(left, btn);
    return row;
  }

  async function triggerFormatDownload(media, fmt) {
    popoverOpen = false;
    renderPopoverContent();
    setMascotCaption('Starting…', true);

    const resp = await safeSendMessage({ action: 'START_DOWNLOAD', media, format: fmt });
    if (resp?.success) {
      activeJobId = resp.jobId;
      setMascotCaption('0%', true);
    } else {
      setMascotCaption('Failed', false);
      setTimeout(() => setMascotCaption('Download', false), 2200);
    }
  }

  async function togglePopover() {
    popoverOpen = !popoverOpen;
    if (popoverOpen) {
      renderPopoverContent(); // Show instant state or spinner
      reportScrapedYoutubeIfNeeded();
      const resp = await safeSendMessage({ action: 'GET_MY_TAB_MEDIA' });
      if (resp?.media && resp.media.length > 0) {
        currentMedia = resp.media[0];
      }
      renderPopoverContent();
    } else {
      renderPopoverContent();
    }
  }

  function mountFloatingMascot(video) {
    if (dismissedForUrl === window.location.href) return;
    if (activeVideo === video && activeHost) {
      positionFloatingWidget();
      return;
    }
    removeFloatingWidget();
    activeVideo = video;

    const host = document.createElement('div');
    host.id = 'dloader-mascot-host';
    host.style.cssText = 'position:fixed;z-index:2147483644;pointer-events:auto;';

    const shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      .wrap { position: relative; display: flex; flex-direction: column; align-items: flex-end; }
      .trigger {
        position: relative;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 3px;
        background: transparent;
        border: none;
        padding: 2px;
        cursor: pointer;
        opacity: 0.9;
        transition: transform 140ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease;
      }
      .trigger:hover { opacity: 1; transform: translateY(-1px); }
      .trigger:active { transform: scale(0.96); }
      .mascot {
        width: 44px;
        height: 44px;
        object-fit: contain;
        display: block;
        filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.45));
      }
      .caption {
        padding: 2px 7px;
        border-radius: 6px;
        background: #0b1f3a;
        color: #f0f4f8;
        border: 1px solid rgba(240, 244, 248, 0.16);
        font-size: 11px;
        font-weight: 600;
        line-height: 14px;
        letter-spacing: 0.01em;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .caption.active {
        background: #ff6b5b;
        border-color: #ff6b5b;
        color: #ffffff;
      }
      .dismiss {
        position: absolute;
        top: -2px;
        right: -4px;
        width: 18px;
        height: 18px;
        border-radius: 999px;
        background: #0b1f3a;
        color: #a8bdd4;
        border: 1px solid rgba(240, 244, 248, 0.18);
        font-size: 11px;
        line-height: 1;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        opacity: 0;
        transition: opacity 140ms ease, color 140ms ease;
      }
      .wrap:hover .dismiss { opacity: 1; }
      .dismiss:hover { color: #ffffff; background: #122b4d; }

      .popover {
        display: none;
        margin-top: 8px;
        width: 356px;
        background: #0b1f3a;
        color: #f0f4f8;
        border: 1px solid rgba(240, 244, 248, 0.14);
        border-radius: 12px;
        box-shadow: 0 12px 32px rgba(7, 20, 38, 0.56);
        overflow: hidden;
      }
      .popover.open { display: flex; flex-direction: column; }
      .pop-head {
        height: 44px;
        padding: 0 12px;
        border-bottom: 1px solid rgba(240, 244, 248, 0.1);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .pop-title {
        flex: 1;
        min-width: 0;
        font-size: 13px;
        font-weight: 500;
        line-height: 1;
        color: #f0f4f8;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .close-btn {
        width: 28px;
        height: 28px;
        border-radius: 6px;
        background: #122b4d;
        border: 1px solid rgba(240, 244, 248, 0.1);
        color: #a8bdd4;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        transition: background-color 140ms ease, color 140ms ease;
      }
      .close-btn:hover { background: #193861; color: #f0f4f8; }

      .tabs-bar {
        height: 44px;
        padding: 0 12px;
        border-bottom: 1px solid rgba(240, 244, 248, 0.1);
        background: rgba(7, 20, 38, 0.7);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .tab-group {
        height: 28px;
        padding: 2px;
        border-radius: 6px;
        background: #122b4d;
        border: 1px solid rgba(240, 244, 248, 0.1);
        display: inline-flex;
        align-items: center;
        gap: 2px;
      }
      .tab-btn {
        height: 100%;
        padding: 0 8px;
        border-radius: 4px;
        border: 1px solid transparent;
        background: transparent;
        color: #7691b0;
        font-size: 11px;
        font-weight: 500;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transition: color 140ms ease, background-color 140ms ease;
      }
      .tab-btn:hover { color: #f0f4f8; }
      .tab-btn.active {
        background: #0b1f3a;
        border-color: rgba(15, 163, 177, 0.45);
        color: #f0f4f8;
      }
      .best-btn {
        height: 28px;
        padding: 0 10px;
        border-radius: 6px;
        background: #ff6b5b;
        color: #ffffff;
        border: 1px solid transparent;
        font-size: 11px;
        font-weight: 500;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        white-space: nowrap;
        flex-shrink: 0;
        transition: background-color 140ms ease, transform 100ms ease;
      }
      .best-btn:hover { background: #f25746; }
      .best-btn:active { transform: scale(0.97); }
      .best-btn svg { display: block; flex-shrink: 0; }
      .best-btn .btn-lbl { display: inline-flex; align-items: center; line-height: 1; transform: translateY(-0.5px); }

      .pop-body {
        max-height: 264px;
        overflow-y: auto;
        scrollbar-width: none;
      }
      .pop-body::-webkit-scrollbar { display: none; }

      .fmt-row {
        height: 44px;
        padding: 0 12px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        border-bottom: 1px solid rgba(240, 244, 248, 0.08);
        transition: background-color 140ms ease;
      }
      .fmt-row:last-child { border-bottom: none; }
      .fmt-row:hover { background: #122b4d; }
      .fmt-left {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
        font-variant-numeric: tabular-nums;
      }
      .fmt-label {
        font-size: 12px;
        font-weight: 500;
        line-height: 1;
        color: #f0f4f8;
        white-space: nowrap;
        width: 62px;
        flex-shrink: 0;
      }
      .fmt-meta {
        font-size: 11px;
        line-height: 1;
        color: #7691b0;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .fmt-btn {
        width: 28px;
        height: 28px;
        padding: 0;
        border-radius: 6px;
        background: #ff6b5b;
        color: #ffffff;
        border: 1px solid transparent;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        transition: background-color 140ms ease, transform 100ms ease;
      }
      .fmt-btn:hover { background: #f25746; }
      .fmt-btn:active { transform: scale(0.95); }
      .fmt-btn svg { display: block; flex-shrink: 0; }
      .empty-msg {
        padding: 22px 14px;
        text-align: center;
        font-size: 12px;
        color: #85858b;
      }
      .drm-box {
        padding: 14px;
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .drm-box img { width: 42px; height: 42px; object-fit: contain; }
      .drm-title { font-size: 12px; font-weight: 600; color: #ededed; }
      .drm-sub { font-size: 11px; color: #85858b; margin-top: 2px; }
    `;

    const wrap = document.createElement('div');
    wrap.className = 'wrap';

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'trigger';
    trigger.title = 'Download with Dloader';

    const img = document.createElement('img');
    img.className = 'mascot';
    img.src = chrome.runtime.getURL('images/mascot-ready.png');
    img.alt = 'Dloader';

    const caption = document.createElement('span');
    caption.id = 'dl-caption';
    caption.className = 'caption';
    caption.textContent = 'Download';

    trigger.append(img, caption);
    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      togglePopover();
    });

    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'dismiss';
    dismiss.title = 'Hide';
    dismiss.textContent = '×';
    dismiss.addEventListener('click', (e) => {
      e.stopPropagation();
      dismissedForUrl = window.location.href;
      removeFloatingWidget();
    });

    const popover = document.createElement('div');
    popover.id = 'dl-popover';
    popover.className = 'popover';

    const popHead = document.createElement('div');
    popHead.className = 'pop-head';
    const popTitle = document.createElement('span');
    popTitle.id = 'dl-pop-title';
    popTitle.className = 'pop-title';
    popTitle.textContent = 'Video';
    const closeBtn = document.createElement('button');
    closeBtn.id = 'dl-close-btn';
    closeBtn.type = 'button';
    closeBtn.className = 'close-btn';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.appendChild(createSvgIcon('close'));
    popHead.append(popTitle, closeBtn);

    const tabsBar = document.createElement('div');
    tabsBar.className = 'tabs-bar';
    const tabGroup = document.createElement('div');
    tabGroup.className = 'tab-group';
    const tabMeta = [
      { id: '', tab: 'video', label: 'Video', active: true },
      { id: '', tab: 'audio', label: 'Audio', active: false },
      { id: 'dl-tab-subs', tab: 'subs', label: 'Subs', active: false },
      { id: 'dl-tab-thumb', tab: 'thumb', label: 'Thumb', active: false }
    ];
    for (const def of tabMeta) {
      const tb = document.createElement('button');
      if (def.id) tb.id = def.id;
      tb.type = 'button';
      tb.className = def.active ? 'tab-btn active' : 'tab-btn';
      tb.dataset.tab = def.tab;
      tb.textContent = def.label;
      tb.addEventListener('click', () => {
        popoverTab = def.tab;
        renderPopoverContent();
      });
      tabGroup.appendChild(tb);
    }

    const bestBtn = document.createElement('button');
    bestBtn.id = 'dl-best-btn';
    bestBtn.type = 'button';
    bestBtn.className = 'best-btn';
    const bestLbl = document.createElement('span');
    bestLbl.className = 'btn-lbl';
    bestLbl.textContent = 'Best';
    bestBtn.append(createSvgIcon('download'), bestLbl);
    tabsBar.append(tabGroup, bestBtn);

    const popBody = document.createElement('div');
    popBody.id = 'dl-pop-body';
    popBody.className = 'pop-body';

    popover.append(popHead, tabsBar, popBody);
    popover.addEventListener('click', (e) => e.stopPropagation());
    closeBtn.addEventListener('click', () => {
      popoverOpen = false;
      renderPopoverContent();
    });

    wrap.append(trigger, dismiss, popover);
    shadow.append(style, wrap);
    document.documentElement.appendChild(host);

    activeHost = host;
    activeShadow = shadow;
    positionFloatingWidget();
  }

  // Close popover when clicking outside on the webpage
  document.addEventListener('click', () => {
    if (popoverOpen) {
      popoverOpen = false;
      renderPopoverContent();
    }
  });

  function watchYoutubeAdClass() {
    if (!isYoutubeHost() || adObserver) return;
    const player = document.querySelector('.html5-video-player');
    if (!player) return;
    adObserver = new MutationObserver(() => {
      if (isYoutubeAdPlaying()) {
        removeFloatingWidget();
      } else {
        requestAnimationFrame(scanAndReportPage);
      }
    });
    adObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
  }

  function scanAndReportPage() {
    if (!isContextValid()) return;
    watchYoutubeAdClass();

    const isTop = window.top === window;
    if (isYoutubeHost() && !isYoutubeOpenVideoPage()) {
      removeFloatingWidget();
      return;
    }

    const videos = getAllVideos();
    const best = findBestOpenVideo();

    const adVideos = videos.filter((v) => isLikelyAdVideo(v));
    const ignoredAdUrls = [];
    for (const av of adVideos) {
      for (const cand of [av.currentSrc, av.src, ...Array.from(av.querySelectorAll('source[src]')).map((s) => s.src)]) {
        if (cand && cand.startsWith('http') && !ignoredAdUrls.includes(cand)) {
          ignoredAdUrls.push(cand);
        }
      }
    }

    const meta = {
      title: isTop ? getCleanTitle() : '',
      thumbnail: isTop ? getThumbnail(best || videos[0]) : resolveMediaUrl(best?.poster || ''),
      duration: best && Number.isFinite(best.duration) ? best.duration : 0,
      isDrm: videos.some((v) => Boolean(v.mediaKeys)),
      hasVideo: Boolean(best),
      subtitles: collectSubtitles(videos),
      ignoredAdUrls,
      pageUrl: isTop ? window.location.href : undefined
    };

    if (isTop || best || ignoredAdUrls.length > 0) {
      safeSendMessage({ action: 'PAGE_META_UPDATE', ...meta });
    }
    const cleanVideos = videos.filter((v) => !isLikelyAdVideo(v));
    if (cleanVideos.length > 0) {
      reportDirectDomVideos(cleanVideos, { ...meta, title: meta.title || getCleanTitle() });
    } else if (isTop) {
      reportStandardPageMetadataMedia({ ...meta, title: meta.title || getCleanTitle() });
    }

    if (inlineButtonEnabled && best) {
      mountFloatingMascot(best);
    } else {
      removeFloatingWidget();
    }
  }

  /**
   * Fallback when MAIN-world page-hook misses ytInitialPlayerResponse (common after
   * temporary-addon reload / late inject). Scrape embedded JSON from page scripts.
   */
  function scrapeYoutubePlayerResponseFromDom() {
    if (typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__) return null;
    if (!isYoutubeOpenVideoPage()) return null;
    try {
      const vid = new URL(window.location.href).searchParams.get('v')
        || (window.location.pathname.startsWith('/shorts/')
          ? window.location.pathname.split('/')[2]
          : null);
      if (!vid) return null;

      const scripts = document.querySelectorAll('script');
      for (const el of scripts) {
        const text = el.textContent || '';
        if (!text.includes('ytInitialPlayerResponse')) continue;
        const marker = 'ytInitialPlayerResponse';
        const idx = text.indexOf(marker);
        if (idx < 0) continue;
        const eq = text.indexOf('=', idx + marker.length);
        if (eq < 0) continue;
        let i = eq + 1;
        while (i < text.length && /\s/.test(text[i])) i++;
        if (text[i] !== '{') continue;
        let depth = 0;
        let end = -1;
        for (let j = i; j < text.length; j++) {
          const ch = text[j];
          if (ch === '{') depth++;
          else if (ch === '}') {
            depth--;
            if (depth === 0) {
              end = j + 1;
              break;
            }
          }
        }
        if (end < 0) continue;
        try {
          const data = JSON.parse(text.slice(i, end));
          if (data?.videoDetails?.videoId === vid && data?.streamingData) {
            return {
              videoId: vid,
              playerJsUrl: document.querySelector('script[src*="/base.js"]')?.getAttribute('src') || '',
              playerResponse: {
                videoDetails: {
                  videoId: data.videoDetails.videoId,
                  title: data.videoDetails.title,
                  lengthSeconds: data.videoDetails.lengthSeconds,
                  thumbnail: data.videoDetails.thumbnail
                },
                streamingData: {
                  formats: data.streamingData.formats || [],
                  adaptiveFormats: data.streamingData.adaptiveFormats || [],
                  hlsManifestUrl: data.streamingData.hlsManifestUrl || ''
                },
                captions: data.captions || null
              }
            };
          }
        } catch {
          // try next script
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  function reportScrapedYoutubeIfNeeded() {
    if (typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__) return;
    const scraped = scrapeYoutubePlayerResponseFromDom();
    if (!scraped?.videoId) return;
    safeSendMessage({
      action: 'REPORT_YOUTUBE_RAW',
      videoId: scraped.videoId,
      playerJsUrl: scraped.playerJsUrl || '',
      playerResponse: scraped.playerResponse
    });
  }

  // ----- SPA Navigation Tracking (universal across all sites) -----
  let lastObservedUrl = window.location.href;
  function handleSpaNavigationIfChanged() {
    const nextUrl = window.location.href;
    if (!shouldClearOnRouteChange(lastObservedUrl, nextUrl)) {
      lastObservedUrl = nextUrl;
      return;
    }
    lastObservedUrl = nextUrl;
    currentMedia = null;
    dismissedForUrl = '';
    removeFloatingWidget();
    safeSendMessage({ action: 'CLEAR_TAB_MEDIA', url: nextUrl });
    setTimeout(() => {
      scanAndReportPage();
      reportScrapedYoutubeIfNeeded();
    }, 600);
  }

  // ----- Strictly validated MAIN-world page-hook bridge -----
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data?.type) return;

    const validated = validatePageWindowMessage(event.data, event.origin, window.location.href);
    if (!validated.ok) return;

    if (validated.type === 'DLOADER_ROUTE_CHANGE') {
      handleSpaNavigationIfChanged();
      return;
    }

    if (!(typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__) && validated.type === 'DLOADER_YOUTUBE_PLAYER_RAW') {
      safeSendMessage({
        action: 'REPORT_YOUTUBE_RAW',
        videoId: validated.videoId,
        playerJsUrl: validated.playerJsUrl || '',
        playerResponse: validated.playerResponse
      });
      return;
    }

    if (validated.type === 'DLOADER_PLATFORM_MEDIA' && validated.media) {
      safeSendMessage({
        action: 'REPORT_PLATFORM_MEDIA',
        media: validated.media
      });
    }
  });

  // Handshake with document_start MAIN-world page-hook so any early payloads are replayed now
  window.postMessage({ type: 'DLOADER_CONTENT_READY' }, '*');

  // Live progress updates on the floating mascot caption + settings sync
  if (isContextValid()) {
    chrome.storage.local.get('dloader_settings', (res) => {
      inlineButtonEnabled = res?.dloader_settings?.inlineButton ?? DEFAULT_SETTINGS.inlineButton;
      skipAdVideos = res?.dloader_settings?.skipAdVideos ?? DEFAULT_SETTINGS.skipAdVideos;
      scanAndReportPage();
      reportScrapedYoutubeIfNeeded();
      setTimeout(reportScrapedYoutubeIfNeeded, 800);
      setTimeout(reportScrapedYoutubeIfNeeded, 2000);
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[STORAGE_KEYS.SETTINGS]) {
        inlineButtonEnabled = Boolean(changes[STORAGE_KEYS.SETTINGS].newValue?.inlineButton);
        skipAdVideos = changes[STORAGE_KEYS.SETTINGS].newValue?.skipAdVideos ?? true;
        if (!inlineButtonEnabled) removeFloatingWidget();
        else scanAndReportPage();
      }
      if (area === 'local' && activeJobId) {
        const jobKey = `${STORAGE_KEYS.JOB_PREFIX}${activeJobId}`;
        const job = changes[jobKey]?.newValue;
        if (!job) return;
        if (job.status === 'completed') {
          setMascotCaption('Saved', true);
          activeJobId = null;
          setTimeout(() => setMascotCaption('Download', false), 2200);
        } else if (job.status === 'error' || job.status === 'cancelled' || job.status === 'paused') {
          setMascotCaption(job.status === 'paused' ? 'Paused' : 'Error', false);
          activeJobId = null;
          setTimeout(() => setMascotCaption('Download', false), 2500);
        } else if (job.status === 'muxing') {
          setMascotCaption('Merging…', true);
        } else {
          const spd = job.speedBps > 0 ? ` · ${formatSpeed(job.speedBps)}` : '';
          setMascotCaption(`${job.progress || 0}%${spd}`, true);
        }
      }
    });

    // Scoped close warning while a download started on this tab is active (where browser allows it).
    window.addEventListener('beforeunload', (ev) => {
      if (!activeJobId) return;
      ev.preventDefault();
      ev.returnValue = '';
    });

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.action === 'COLLECT_PAGE_MEDIA') {
        scanAndReportPage();
        if (!(typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__) && isYoutubeHost()) {
          window.postMessage({ type: 'DLOADER_REQUEST_YOUTUBE_EXTRACT' }, '*');
        }
        sendResponse({ ok: true });
        return true;
      }
      return false;
    });
  }

  document.addEventListener('play', (e) => {
    if (e.target?.tagName === 'VIDEO') requestAnimationFrame(scanAndReportPage);
  }, true);

  document.addEventListener('loadedmetadata', (e) => {
    if (e.target?.tagName === 'VIDEO') requestAnimationFrame(scanAndReportPage);
  }, true);

  document.addEventListener('loadeddata', (e) => {
    if (e.target?.tagName === 'VIDEO') requestAnimationFrame(scanAndReportPage);
  }, true);

  document.addEventListener('canplay', (e) => {
    if (e.target?.tagName === 'VIDEO') requestAnimationFrame(scanAndReportPage);
  }, true);

  // Watch dynamically mounted video players and SPA route changes across all sites
  let domScanTimer = null;
  if (typeof MutationObserver !== 'undefined' && document.documentElement) {
    const domObs = new MutationObserver((mutations) => {
      if (normalizeRouteUrl(window.location.href) !== normalizeRouteUrl(lastObservedUrl)) {
        handleSpaNavigationIfChanged();
      }
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node.nodeType === 1 && (node.tagName === 'VIDEO' || node.querySelector?.('video'))) {
            clearTimeout(domScanTimer);
            domScanTimer = setTimeout(scanAndReportPage, 250);
            return;
          }
        }
      }
    });
    domObs.observe(document.documentElement, { childList: true, subtree: true });
  }

  window.addEventListener('popstate', handleSpaNavigationIfChanged);
  window.addEventListener('hashchange', handleSpaNavigationIfChanged);
  if (window.navigation && typeof window.navigation.addEventListener === 'function') {
    window.navigation.addEventListener('navigatesuccess', handleSpaNavigationIfChanged);
  }

  window.addEventListener('scroll', () => {
    if (activeHost) requestAnimationFrame(positionFloatingWidget);
  }, { passive: true });

  window.addEventListener('resize', () => {
    if (activeHost) requestAnimationFrame(positionFloatingWidget);
  }, { passive: true });

  document.addEventListener('yt-navigate-finish', () => {
    handleSpaNavigationIfChanged();
    setTimeout(scanAndReportPage, 700);
  });

  setTimeout(scanAndReportPage, 900);
})();
