// Dloader Isolated-World Content Script
// Detects DOM videos (incl. shadow DOM), DRM status, subtitles, metadata, bridges page-hook,
// and optionally renders a clean matte inline download chip on active videos.

import { DEFAULT_SETTINGS, createId, resolutionToLabel } from '../shared/schema.js';

(function () {
  if (window.__dloaderContentLoaded) return;
  window.__dloaderContentLoaded = true;

  let inlineButtonEnabled = DEFAULT_SETTINGS.inlineButton;
  let activeChipHost = null;
  let activeChipVideo = null;

  function isContextValid() {
    return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id);
  }

  function safeSendMessage(payload) {
    if (!isContextValid()) return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          if (chrome.runtime.lastError) {
            resolve(null);
          } else {
            resolve(resp || null);
          }
        });
      } catch {
        resolve(null);
      }
    });
  }

  // ----- Video discovery & scoring (incl. shadow DOM) -----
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
      // ignore closed/restricted shadow roots
    }
    return Array.from(new Set(videos));
  }

  function scoreVideo(v) {
    if (!v) return -1;
    const width = v.offsetWidth || v.videoWidth || 0;
    const height = v.offsetHeight || v.videoHeight || 0;
    const duration = Number.isFinite(v.duration) ? v.duration : 0;
    let score = width * height;
    if (width < 120 || height < 80) score -= 5000000;
    if (!v.paused && !v.ended) score += 600000;
    if (duration > 20) score += 1000000 + duration * 100;
    if (v.currentTime > 0) score += 80000;
    if (v.classList.contains('html5-main-video')) score += 8000000;
    return score;
  }

  function findBestVideo() {
    const videos = getAllVideos();
    if (videos.length === 0) return null;
    videos.sort((a, b) => scoreVideo(b) - scoreVideo(a));
    return videos[0];
  }

  function getCleanTitle() {
    const host = window.location.hostname;
    if (host.includes('youtube.com')) {
      const h1 = document.querySelector('ytd-watch-metadata h1, h1.ytd-video-primary-info-renderer');
      if (h1?.textContent?.trim()) return h1.textContent.trim();
    }
    const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content');
    const raw = (ogTitle || document.title || 'Video').trim();
    return raw.replace(/^\(\d+\)\s*/, '').replace(/\s*[-|•]\s*YouTube$/i, '').trim() || 'Video';
  }

  function getThumbnail(video) {
    const host = window.location.hostname;
    if (host.includes('youtube.com')) {
      const u = new URL(window.location.href);
      const vid = u.pathname.startsWith('/shorts/') ? u.pathname.split('/')[2] : u.searchParams.get('v');
      if (vid) return `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
    }
    const selectors = [
      'meta[property="og:image"]',
      'meta[name="twitter:image"]',
      'meta[property="twitter:image"]'
    ];
    for (const sel of selectors) {
      const content = document.querySelector(sel)?.getAttribute('content');
      if (content && content.startsWith('http')) return content;
    }
    if (video?.poster && video.poster.startsWith('http')) return video.poster;
    return '';
  }

  function collectSubtitles(videos) {
    const subs = [];
    const seen = new Set();
    for (const v of videos) {
      const tracks = v.querySelectorAll('track[src]');
      for (const t of tracks) {
        const kind = (t.kind || 'subtitles').toLowerCase();
        if (kind !== 'subtitles' && kind !== 'captions') continue;
        const src = t.src;
        if (!src || !src.startsWith('http') || seen.has(src)) continue;
        seen.add(src);
        subs.push({
          url: src,
          label: t.label || t.srclang || 'Subtitles',
          lang: t.srclang || ''
        });
      }
    }
    return subs;
  }

  function reportDirectDomVideos(videos, meta) {
    for (const v of videos) {
      const isDrm = Boolean(v.mediaKeys);
      const candidates = [];
      if (v.currentSrc && v.currentSrc.startsWith('http')) candidates.push(v.currentSrc);
      if (v.src && v.src.startsWith('http')) candidates.push(v.src);
      v.querySelectorAll('source[src]').forEach((s) => {
        if (s.src && s.src.startsWith('http')) candidates.push(s.src);
      });

      const unique = Array.from(new Set(candidates));
      if (unique.length === 0 && !isDrm) continue;

      const h = v.videoHeight || 0;
      const w = v.videoWidth || 0;
      const formats = unique.map((u) => {
        const lower = u.toLowerCase();
        const isHls = lower.includes('.m3u8');
        const ext = lower.includes('.webm') ? 'webm' : 'mp4';
        return {
          id: createId('fmt'),
          url: u,
          height: h,
          width: w,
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
          headers: {
            referer: window.location.href,
            origin: window.location.origin
          },
          formats,
          subtitles: meta.subtitles
        }
      });
    }
  }

  function scanAndReportPage() {
    if (!isContextValid()) return;
    const videos = getAllVideos();
    const best = findBestVideo();
    const isTop = window.top === window;

    const meta = {
      title: isTop ? getCleanTitle() : '',
      thumbnail: isTop ? getThumbnail(best) : (best?.poster || ''),
      duration: best && Number.isFinite(best.duration) ? best.duration : 0,
      isDrm: videos.some((v) => Boolean(v.mediaKeys)),
      subtitles: collectSubtitles(videos),
      pageUrl: isTop ? window.location.href : undefined
    };

    if (isTop || best) {
      safeSendMessage({ action: 'PAGE_META_UPDATE', ...meta });
    }
    if (videos.length > 0) {
      reportDirectDomVideos(videos, {
        ...meta,
        title: meta.title || getCleanTitle()
      });
    }
    if (inlineButtonEnabled && best && (best.offsetWidth >= 260 && best.offsetHeight >= 150)) {
      attachInlineChip(best);
    } else if (!inlineButtonEnabled) {
      removeInlineChip();
    }
  }

  // ----- Optional Matte Inline Download Chip (Shadow DOM, zero style bleed) -----
  function removeInlineChip() {
    if (activeChipHost) {
      activeChipHost.remove();
      activeChipHost = null;
      activeChipVideo = null;
    }
  }

  function positionInlineChip() {
    if (!activeChipHost || !activeChipVideo) return;
    if (!document.contains(activeChipVideo)) {
      removeInlineChip();
      return;
    }
    const rect = activeChipVideo.getBoundingClientRect();
    if (rect.width < 240 || rect.height < 140 || rect.bottom < 0 || rect.top > window.innerHeight) {
      activeChipHost.style.display = 'none';
      return;
    }
    activeChipHost.style.display = 'block';
    activeChipHost.style.top = `${Math.max(8, rect.top + 10)}px`;
    activeChipHost.style.left = `${Math.max(8, rect.right - 118)}px`;
  }

  function attachInlineChip(video) {
    if (activeChipVideo === video && activeChipHost) {
      positionInlineChip();
      return;
    }
    removeInlineChip();
    activeChipVideo = video;

    const host = document.createElement('div');
    host.id = 'dloader-inline-chip-host';
    host.style.cssText = 'position:fixed;z-index:2147483640;pointer-events:auto;';

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      .chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 28px;
        padding: 0 10px 0 6px;
        border-radius: 8px;
        background: #19191b;
        color: #ededed;
        border: 1px solid rgba(255, 255, 255, 0.14);
        font: 500 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        cursor: pointer;
        opacity: 0.72;
        transition: opacity 140ms ease, background-color 140ms ease, transform 120ms ease;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.28);
      }
      .chip:hover {
        opacity: 1;
        background: #232325;
      }
      .chip:active {
        transform: scale(0.97);
      }
      .chip img {
        width: 16px;
        height: 16px;
        border-radius: 4px;
        display: block;
      }
      .chip.saved {
        background: #e85d2a;
        border-color: #e85d2a;
        color: #ffffff;
        opacity: 1;
      }
    `;

    const btn = document.createElement('button');
    btn.className = 'chip';
    btn.type = 'button';

    const img = document.createElement('img');
    img.src = chrome.runtime.getURL('images/logo.png');
    img.alt = '';

    const label = document.createElement('span');
    label.textContent = 'Download';

    btn.append(img, label);
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      e.preventDefault();
      label.textContent = 'Starting…';
      const resp = await safeSendMessage({ action: 'QUICK_DOWNLOAD_BEST' });
      if (resp?.success) {
        btn.classList.add('saved');
        label.textContent = 'Queued';
        setTimeout(() => {
          btn.classList.remove('saved');
          label.textContent = 'Download';
        }, 1800);
      } else {
        label.textContent = 'Open popup';
        setTimeout(() => { label.textContent = 'Download'; }, 1600);
      }
    });

    shadow.append(style, btn);
    document.documentElement.appendChild(host);
    activeChipHost = host;
    positionInlineChip();
  }

  // ----- Bridge MAIN-world page-hook messages -----
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.type !== 'DLOADER_PLATFORM_MEDIA') return;
    const media = event.data.payload;
    if (!media) return;
    safeSendMessage({
      action: 'REPORT_PLATFORM_MEDIA',
      media: {
        ...media,
        headers: {
          referer: window.location.href,
          origin: window.location.origin
        }
      }
    });
  });

  // Load settings & watch for toggle changes
  if (isContextValid()) {
    chrome.storage.local.get('dloader_settings', (res) => {
      inlineButtonEnabled = res?.dloader_settings?.inlineButton ?? DEFAULT_SETTINGS.inlineButton;
      scanAndReportPage();
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.dloader_settings) {
        inlineButtonEnabled = changes.dloader_settings.newValue?.inlineButton ?? true;
        if (!inlineButtonEnabled) {
          removeInlineChip();
        } else {
          scanAndReportPage();
        }
      }
    });

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.action === 'COLLECT_PAGE_MEDIA') {
        scanAndReportPage();
        sendResponse({ ok: true });
        return true;
      }
      return false;
    });
  }

  // Event-driven updates (no heavy 1s polling loop!)
  document.addEventListener('play', (e) => {
    if (e.target?.tagName === 'VIDEO') {
      requestAnimationFrame(scanAndReportPage);
    }
  }, true);

  document.addEventListener('loadedmetadata', (e) => {
    if (e.target?.tagName === 'VIDEO') {
      requestAnimationFrame(scanAndReportPage);
    }
  }, true);

  window.addEventListener('scroll', () => {
    if (activeChipHost) requestAnimationFrame(positionInlineChip);
  }, { passive: true });

  window.addEventListener('resize', () => {
    if (activeChipHost) requestAnimationFrame(positionInlineChip);
  }, { passive: true });

  document.addEventListener('yt-navigate-finish', () => {
    removeInlineChip();
    setTimeout(scanAndReportPage, 900);
  });

  setTimeout(scanAndReportPage, 800);
})();
