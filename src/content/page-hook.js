// Dloader MAIN-world read-only platform extractor (YouTube, Instagram, Facebook, TikTok, X)
// Strictly gates YouTube to actively opened /watch or /shorts videoId (ignores sidebar hover previews).

(function () {
  if (window.__dloaderPageHookLoaded) return;
  window.__dloaderPageHookLoaded = true;

  const MSG_MEDIA = 'DLOADER_PLATFORM_MEDIA';
  const MSG_YT_RAW = 'DLOADER_YOUTUBE_PLAYER_RAW';
  const MSG_ROUTE = 'DLOADER_ROUTE_CHANGE';

  function emit(type, payload) {
    try {
      window.postMessage({ type, payload }, '*');
    } catch {
      // ignore
    }
  }

  function resolutionLabel(h) {
    if (!h) return 'Auto';
    if (h >= 2160) return '2160p 4K';
    if (h >= 1440) return '1440p';
    return `${h}p`;
  }

  function getCurrentYoutubeVideoId() {
    try {
      const u = new URL(window.location.href);
      if (!u.hostname.includes('youtube.com')) return null;
      if (u.pathname.startsWith('/watch')) return u.searchParams.get('v') || null;
      if (u.pathname.startsWith('/shorts/')) return u.pathname.split('/')[2] || null;
      return null;
    } catch {
      return null;
    }
  }

  function getPlayerJsUrl() {
    try {
      if (typeof window.ytcfg?.get === 'function') {
        const p = window.ytcfg.get('PLAYER_JS_URL');
        if (p) return p;
      }
      const script = document.querySelector('script[src*="/base.js"]');
      return script ? script.getAttribute('src') : '';
    } catch {
      return '';
    }
  }

  function emitYoutubeRaw(data) {
    if (!data || !data.streamingData || !data.videoDetails) return;
    const activeVid = getCurrentYoutubeVideoId();
    const payloadVid = data.videoDetails.videoId;
    // Ignore homepage/sidebar hover-preview player calls that don't match the open video!
    if (!activeVid || !payloadVid || payloadVid !== activeVid) return;

    emit(MSG_YT_RAW, {
      videoId: payloadVid,
      playerJsUrl: getPlayerJsUrl(),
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
    });
  }

  // ----- Instagram / Facebook JSON payload extraction -----
  function scanSocialJson(obj, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 9) return;

    if (Array.isArray(obj.video_versions) && obj.video_versions.length > 0) {
      const formats = [];
      const seen = new Set();
      for (const v of obj.video_versions) {
        if (!v?.url || seen.has(v.url)) continue;
        seen.add(v.url);
        const h = v.height || 0;
        formats.push({
          url: v.url,
          height: h,
          width: v.width || 0,
          label: h ? resolutionLabel(h) : 'HD',
          ext: 'mp4',
          protocol: 'direct',
          hasVideo: true,
          hasAudio: true
        });
      }
      if (formats.length > 0) {
        const id = obj.id || obj.pk || obj.code || formats[0].url.slice(-24);
        const caption = obj.caption?.text || document.title || 'Instagram Video';
        const thumb = obj.image_versions2?.candidates?.[0]?.url || '';
        emit(MSG_MEDIA, {
          dedupKey: `instagram_${id}`,
          sourceUrl: window.location.href,
          host: 'instagram.com',
          title: caption.slice(0, 80),
          thumbnail: thumb,
          duration: obj.video_duration || 0,
          protocol: 'direct',
          formats
        });
      }
    }

    const fbHd = obj.browser_native_hd_url || obj.playable_url_quality_hd;
    const fbSd = obj.browser_native_sd_url || obj.playable_url;
    if (fbHd || fbSd) {
      const formats = [];
      if (fbHd) {
        formats.push({ url: fbHd, height: 1080, label: '1080p', ext: 'mp4', protocol: 'direct', hasVideo: true, hasAudio: true });
      }
      if (fbSd && fbSd !== fbHd) {
        formats.push({ url: fbSd, height: 480, label: '480p', ext: 'mp4', protocol: 'direct', hasVideo: true, hasAudio: true });
      }
      if (formats.length > 0) {
        const id = obj.id || obj.video_id || (fbHd || fbSd).slice(-24);
        emit(MSG_MEDIA, {
          dedupKey: `facebook_${id}`,
          sourceUrl: window.location.href,
          host: 'facebook.com',
          title: obj.name || obj.title || document.title || 'Facebook Video',
          thumbnail: obj.preferred_thumbnail?.image?.uri || '',
          duration: obj.playable_duration_in_ms ? obj.playable_duration_in_ms / 1000 : 0,
          protocol: 'direct',
          formats
        });
      }
    }

    if (Array.isArray(obj)) {
      for (let i = 0; i < Math.min(obj.length, 30); i++) {
        scanSocialJson(obj[i], depth + 1);
      }
    } else {
      const keys = Object.keys(obj);
      for (let i = 0; i < Math.min(keys.length, 40); i++) {
        const val = obj[keys[i]];
        if (val && typeof val === 'object') {
          scanSocialJson(val, depth + 1);
        }
      }
    }
  }

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = async function (...args) {
      const resp = await origFetch.apply(this, args);
      try {
        const url = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
        const ct = resp.headers?.get('content-type') || '';
        if (ct.includes('json')) {
          if (url.includes('/youtubei/v1/player')) {
            resp.clone().json().then(emitYoutubeRaw).catch(() => {});
          } else if (url.includes('graphql') || url.includes('/api/v1/media') || url.includes('/api/v1/feed')) {
            resp.clone().json().then((j) => scanSocialJson(j, 0)).catch(() => {});
          }
        }
      } catch {
        // never interfere with page fetch
      }
      return resp;
    };
  }

  // Notify isolated script cleanly on YouTube SPA route changes
  let lastHref = window.location.href;
  function notifyRouteChange() {
    if (window.location.href !== lastHref) {
      lastHref = window.location.href;
      emit(MSG_ROUTE, { url: lastHref, videoId: getCurrentYoutubeVideoId() });
    }
  }

  function checkInitialYoutube() {
    const vid = getCurrentYoutubeVideoId();
    if (!vid) return;
    try {
      if (window.ytInitialPlayerResponse?.videoDetails?.videoId === vid) {
        emitYoutubeRaw(window.ytInitialPlayerResponse);
      }
    } catch {
      // ignore
    }
  }

  if (window.location.hostname.includes('youtube.com')) {
    window.addEventListener('yt-navigate-start', () => {
      emit(MSG_ROUTE, { url: window.location.href, videoId: null });
    });
    window.addEventListener('yt-navigate-finish', () => {
      notifyRouteChange();
      setTimeout(checkInitialYoutube, 400);
      setTimeout(checkInitialYoutube, 1200);
    });
    window.addEventListener('popstate', notifyRouteChange);
    checkInitialYoutube();
    setTimeout(checkInitialYoutube, 1200);
  }
})();
