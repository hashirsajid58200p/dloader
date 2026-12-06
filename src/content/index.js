// Dloader Isolated-World Content Script
// - Strict open-video gating (hides on homepage, hover previews, and YouTube ads)
// - Bridges MAIN-world page-hook payloads to background
// - Renders standalone floating Dloader Mascot + in-page Video (SD->4K UHD) / Audio (MP3/M4A) / Subs picker

import {
  DEFAULT_SETTINGS,
  createId,
  formatBytes,
  formatSpeed,
  resolutionToLabel
} from '../shared/schema.js';

(function () {
  if (window.__dloaderContentLoaded) return;
  window.__dloaderContentLoaded = true;

  let inlineButtonEnabled = DEFAULT_SETTINGS.inlineButton;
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
    return window.location.hostname.includes('youtube.com');
  }

  function isYoutubeOpenVideoPage() {
    if (!isYoutubeHost()) return true;
    const p = window.location.pathname;
    return p.startsWith('/watch') || p.startsWith('/shorts/');
  }

  function isYoutubeAdPlaying() {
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

  function isRealOpenVideo(v) {
    if (!v || !document.contains(v)) return false;
    const rect = v.getBoundingClientRect();
    if (rect.width < 280 || rect.height < 160) return false;
    if (rect.bottom <= 20 || rect.top >= window.innerHeight - 20) return false;

    if (isYoutubeHost()) {
      if (!isYoutubeOpenVideoPage()) return false;
      if (isYoutubeAdPlaying()) return false;
      return v.classList.contains('html5-main-video') || rect.width >= 320;
    }

    // General sites: require real loaded media (skip silent hover preview thumbnails & short ad loops)
    if (v.readyState < 2 && v.paused && v.currentTime === 0) return false;
    const dur = v.duration;
    if (Number.isFinite(dur) && dur > 0 && dur < 5) return false;
    return true;
  }

  function scoreVideo(v) {
    const rect = v.getBoundingClientRect();
    const duration = Number.isFinite(v.duration) ? v.duration : 0;
    let score = rect.width * rect.height;
    if (!v.paused && !v.ended) score += 800000;
    if (duration > 20) score += 1000000 + duration * 100;
    if (v.currentTime > 0) score += 100000;
    if (v.classList.contains('html5-main-video')) score += 10000000;
    return score;
  }

  function findBestOpenVideo() {
    if (!isYoutubeOpenVideoPage() || isYoutubeAdPlaying()) return null;
    const candidates = getAllVideos().filter(isRealOpenVideo);
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => scoreVideo(b) - scoreVideo(a));
    return candidates[0];
  }

  function getCleanTitle() {
    if (isYoutubeHost()) {
      const h1 = document.querySelector('ytd-watch-metadata h1, h1.ytd-video-primary-info-renderer');
      if (h1?.textContent?.trim()) return h1.textContent.trim();
    }
    const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content');
    const raw = (ogTitle || document.title || 'Video').trim();
    return raw.replace(/^\(\d+\)\s*/, '').replace(/\s*[-|•]\s*YouTube$/i, '').trim() || 'Video';
  }

  function getThumbnail(video) {
    if (isYoutubeHost()) {
      const u = new URL(window.location.href);
      const vid = u.pathname.startsWith('/shorts/') ? u.pathname.split('/')[2] : u.searchParams.get('v');
      if (vid) return `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
    }
    for (const sel of ['meta[property="og:image"]', 'meta[name="twitter:image"]', 'meta[property="twitter:image"]']) {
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
      pop.style.width = `${Math.max(240, Math.min(316, window.innerWidth - right - 12))}px`;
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

  const DOWNLOAD_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
  const CHECK_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
  const CLOSE_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

  function renderPopoverContent() {
    if (!activeShadow) return;
    const panel = activeShadow.getElementById('dl-popover');
    if (!panel) return;
    panel.classList.toggle('open', popoverOpen);
    if (!popoverOpen) return;

    const titleEl = activeShadow.getElementById('dl-pop-title');
    const bestBtn = activeShadow.getElementById('dl-best-btn');
    const subsTabBtn = activeShadow.getElementById('dl-tab-subs');
    const bodyEl = activeShadow.getElementById('dl-pop-body');

    // Sync active tab visual
    activeShadow.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === popoverTab);
    });

    if (!currentMedia) {
      titleEl.textContent = getCleanTitle();
      bestBtn.style.display = 'none';
      subsTabBtn.style.display = 'none';
      bodyEl.innerHTML = '<div class="empty-msg">Scanning video qualities…</div>';
      return;
    }

    titleEl.textContent = currentMedia.title || getCleanTitle();

    if (currentMedia.isDrm && (!currentMedia.formats || currentMedia.formats.length === 0)) {
      bestBtn.style.display = 'none';
      subsTabBtn.style.display = 'none';
      bodyEl.innerHTML = `
        <div class="drm-box">
          <img src="${chrome.runtime.getURL('images/mascot-error.png')}" alt="" />
          <div>
            <div class="drm-title">DRM protected</div>
            <div class="drm-sub">Encrypted stream cannot be downloaded</div>
          </div>
        </div>
      `;
      return;
    }

    const formats = currentMedia.formats || [];
    const videoFormats = formats.filter((f) => f.hasVideo !== false);
    const audioFormats = formats.filter((f) => f.hasVideo === false);
    const subs = currentMedia.subtitles || [];

    subsTabBtn.style.display = subs.length > 0 ? 'inline-flex' : 'none';
    if (popoverTab === 'subs' && subs.length === 0) popoverTab = 'video';

    bestBtn.style.display = videoFormats.length > 0 ? 'inline-flex' : 'none';
    if (videoFormats.length > 0) {
      bestBtn.innerHTML = `${DOWNLOAD_SVG}<span class="btn-lbl">Best ${videoFormats[0].label || 'MP4'}</span>`;
      bestBtn.onclick = () => triggerFormatDownload(currentMedia, videoFormats[0]);
    }

    bodyEl.replaceChildren();

    if (popoverTab === 'video') {
      if (videoFormats.length === 0) {
        bodyEl.innerHTML = '<div class="empty-msg">No video qualities found</div>';
        return;
      }
      for (const fmt of videoFormats) {
        bodyEl.appendChild(createFormatRow(currentMedia, fmt));
      }
    } else if (popoverTab === 'audio') {
      if (audioFormats.length === 0) {
        bodyEl.innerHTML = '<div class="empty-msg">No audio tracks found</div>';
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
        btn.innerHTML = DOWNLOAD_SVG;
        btn.addEventListener('click', async () => {
          await safeSendMessage({ action: 'DOWNLOAD_SUBTITLE', title: currentMedia.title, subtitle: sub });
          btn.innerHTML = CHECK_SVG;
          setTimeout(() => { btn.innerHTML = DOWNLOAD_SVG; }, 1500);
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
    label.textContent = fmt.label || 'Auto';
    left.appendChild(label);

    const parts = [(fmt.ext || 'mp4').toUpperCase()];
    if (fmt.fps >= 50) parts.push(`${Math.round(fmt.fps)}fps`);
    const sz = formatBytes(fmt.sizeBytes || fmt.estimatedBytes);
    if (sz) parts.push(sz);

    const meta = document.createElement('span');
    meta.className = 'fmt-meta';
    meta.textContent = parts.join(' · ');
    left.appendChild(meta);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fmt-btn';
    btn.title = `Download ${fmt.label || 'video'}`;
    btn.setAttribute('aria-label', btn.title);
    btn.innerHTML = DOWNLOAD_SVG;
    btn.addEventListener('click', () => triggerFormatDownload(media, fmt));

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

    const shadow = host.attachShadow({ mode: 'open' });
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
        background: #19191b;
        color: #ededed;
        border: 1px solid rgba(255, 255, 255, 0.14);
        font-size: 11px;
        font-weight: 600;
        line-height: 14px;
        letter-spacing: 0.01em;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .caption.active {
        background: #f05818;
        border-color: #f05818;
        color: #ffffff;
      }
      .dismiss {
        position: absolute;
        top: -2px;
        right: -4px;
        width: 18px;
        height: 18px;
        border-radius: 999px;
        background: #19191b;
        color: #a1a1a6;
        border: 1px solid rgba(255, 255, 255, 0.16);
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
      .dismiss:hover { color: #ffffff; background: #2b2b2e; }

      .popover {
        display: none;
        margin-top: 8px;
        width: 344px;
        background: #1a1a1d;
        color: #f2f1ef;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 12px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
        overflow: hidden;
      }
      .popover.open { display: flex; flex-direction: column; }
      .pop-head {
        height: 44px;
        padding: 0 12px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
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
        color: #f2f1ef;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .close-btn {
        width: 28px;
        height: 28px;
        border-radius: 6px;
        background: #232327;
        border: 1px solid rgba(255, 255, 255, 0.08);
        color: #a5a5ac;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        transition: background-color 140ms ease, color 140ms ease;
      }
      .close-btn:hover { background: #2c2c31; color: #f2f1ef; }

      .tabs-bar {
        height: 44px;
        padding: 0 12px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        background: rgba(20, 20, 22, 0.65);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .tab-group {
        height: 28px;
        padding: 2px;
        border-radius: 6px;
        background: #232327;
        border: 1px solid rgba(255, 255, 255, 0.08);
        display: inline-flex;
        align-items: center;
        gap: 2px;
      }
      .tab-btn {
        height: 100%;
        padding: 0 10px;
        border-radius: 4px;
        border: 1px solid transparent;
        background: transparent;
        color: #7c7c84;
        font-size: 11px;
        font-weight: 500;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transition: color 140ms ease, background-color 140ms ease;
      }
      .tab-btn:hover { color: #f2f1ef; }
      .tab-btn.active {
        background: #1a1a1d;
        border-color: rgba(255, 255, 255, 0.14);
        color: #f2f1ef;
      }
      .best-btn {
        height: 28px;
        padding: 0 10px;
        border-radius: 6px;
        background: #f05818;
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
      .best-btn:hover { background: #dc4c10; }
      .best-btn:active { transform: scale(0.97); }
      .best-btn svg { display: block; flex-shrink: 0; }
      .best-btn .btn-lbl { display: inline-flex; align-items: center; line-height: 1; transform: translateY(-0.5px); }

      .pop-body {
        max-height: 264px;
        overflow-y: auto;
      }
      .pop-body::-webkit-scrollbar { width: 6px; }
      .pop-body::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.16); border-radius: 99px; }

      .fmt-row {
        height: 44px;
        padding: 0 12px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        transition: background-color 140ms ease;
      }
      .fmt-row:last-child { border-bottom: none; }
      .fmt-row:hover { background: #232327; }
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
        color: #f2f1ef;
        white-space: nowrap;
        width: 62px;
        flex-shrink: 0;
      }
      .fmt-meta {
        font-size: 11px;
        line-height: 1;
        color: #7c7c84;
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
        background: #f05818;
        color: #ffffff;
        border: 1px solid transparent;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        transition: background-color 140ms ease, transform 100ms ease;
      }
      .fmt-btn:hover { background: #dc4c10; }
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
    popover.innerHTML = `
      <div class="pop-head">
        <span id="dl-pop-title" class="pop-title">Video</span>
        <button id="dl-close-btn" type="button" class="close-btn" aria-label="Close">${CLOSE_SVG}</button>
      </div>
      <div class="tabs-bar">
        <div class="tab-group">
          <button type="button" class="tab-btn active" data-tab="video">Video</button>
          <button type="button" class="tab-btn" data-tab="audio">Audio</button>
          <button id="dl-tab-subs" type="button" class="tab-btn" data-tab="subs">Subs</button>
        </div>
        <button id="dl-best-btn" type="button" class="best-btn">${DOWNLOAD_SVG}<span class="btn-lbl">Best</span></button>
      </div>
      <div id="dl-pop-body" class="pop-body"></div>
    `;

    popover.addEventListener('click', (e) => e.stopPropagation());
    popover.querySelector('#dl-close-btn').addEventListener('click', () => {
      popoverOpen = false;
      renderPopoverContent();
    });
    popover.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        popoverTab = btn.dataset.tab;
        renderPopoverContent();
      });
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
      reportDirectDomVideos(videos, { ...meta, title: meta.title || getCleanTitle() });
    }

    if (inlineButtonEnabled && best) {
      mountFloatingMascot(best);
    } else {
      removeFloatingWidget();
    }
  }

  // ----- Bridge MAIN-world page-hook messages -----
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data?.type) return;

    if (event.data.type === 'DLOADER_ROUTE_CHANGE') {
      currentMedia = null;
      activeJobId = null;
      dismissedForUrl = '';
      removeFloatingWidget();
      safeSendMessage({ action: 'CLEAR_TAB_MEDIA', url: event.data.payload?.url || window.location.href });
      return;
    }

    if (event.data.type === 'DLOADER_YOUTUBE_PLAYER_RAW') {
      const p = event.data.payload;
      if (p?.videoId) {
        safeSendMessage({
          action: 'REPORT_YOUTUBE_RAW',
          videoId: p.videoId,
          playerJsUrl: p.playerJsUrl || '',
          playerResponse: p.playerResponse
        });
      }
      return;
    }

    if (event.data.type === 'DLOADER_PLATFORM_MEDIA' && event.data.payload) {
      safeSendMessage({
        action: 'REPORT_PLATFORM_MEDIA',
        media: {
          ...event.data.payload,
          headers: { referer: window.location.href, origin: window.location.origin }
        }
      });
    }
  });

  // Live progress updates on the floating mascot caption + settings sync
  if (isContextValid()) {
    chrome.storage.local.get('dloader_settings', (res) => {
      inlineButtonEnabled = res?.dloader_settings?.inlineButton ?? DEFAULT_SETTINGS.inlineButton;
      scanAndReportPage();
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.dloader_settings) {
        inlineButtonEnabled = changes.dloader_settings.newValue?.inlineButton ?? true;
        if (!inlineButtonEnabled) removeFloatingWidget();
        else scanAndReportPage();
      }
      if (area === 'session' && changes.dloader_queue && activeJobId) {
        const jobs = changes.dloader_queue.newValue || [];
        const job = jobs.find((j) => j.id === activeJobId);
        if (!job) return;
        if (job.status === 'completed') {
          setMascotCaption('Saved', true);
          activeJobId = null;
          setTimeout(() => setMascotCaption('Download', false), 2200);
        } else if (job.status === 'error') {
          setMascotCaption('Error', false);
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

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.action === 'COLLECT_PAGE_MEDIA') {
        scanAndReportPage();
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

  window.addEventListener('scroll', () => {
    if (activeHost) requestAnimationFrame(positionFloatingWidget);
  }, { passive: true });

  window.addEventListener('resize', () => {
    if (activeHost) requestAnimationFrame(positionFloatingWidget);
  }, { passive: true });

  document.addEventListener('yt-navigate-finish', () => {
    currentMedia = null;
    dismissedForUrl = '';
    removeFloatingWidget();
    setTimeout(scanAndReportPage, 700);
  });

  setTimeout(scanAndReportPage, 900);
})();
