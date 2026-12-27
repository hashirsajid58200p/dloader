// Dloader Store-Build MAIN-world read-only SPA route & social JSON detector (Instagram, Facebook, X)

(function () {
  if (window.__dloaderPageHookLoaded) return;
  window.__dloaderPageHookLoaded = true;

  const MSG_MEDIA = 'DLOADER_PLATFORM_MEDIA';
  const MSG_ROUTE = 'DLOADER_ROUTE_CHANGE';

  function emit(type, payload) {
    try {
      window.postMessage({ type, payload }, '*');
    } catch {
      // ignore
    }
  }

  function resolutionLabel(h) {
    if (!h) return 'Original';
    if (h >= 2160) return `${h}p 4K`;
    return `${h}p`;
  }

  function scanSocialJson(obj, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 9) return;

    if (Array.isArray(obj.video_versions) && obj.video_versions.length > 0) {
      const formats = [];
      const seen = new Set();
      for (const v of obj.video_versions) {
        if (!v?.url || seen.has(v.url)) continue;
        seen.add(v.url);
        const h = Number(v.height) || 0;
        formats.push({
          url: v.url,
          height: h,
          width: Number(v.width) || 0,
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
      const knownH = Number(obj.original_height || obj.height || 0) || 0;
      const knownW = Number(obj.original_width || obj.width || 0) || 0;
      if (fbHd) {
        formats.push({
          url: fbHd,
          height: knownH,
          width: knownW,
          label: knownH ? resolutionLabel(knownH) : 'HD',
          ext: 'mp4',
          protocol: 'direct',
          hasVideo: true,
          hasAudio: true
        });
      }
      if (fbSd && fbSd !== fbHd) {
        formats.push({
          url: fbSd,
          height: 0,
          width: 0,
          label: 'SD',
          ext: 'mp4',
          protocol: 'direct',
          hasVideo: true,
          hasAudio: true
        });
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
        if (ct.includes('json') && (url.includes('graphql') || url.includes('/api/v1/media') || url.includes('/api/v1/feed'))) {
          resp.clone().json().then((j) => scanSocialJson(j, 0)).catch(() => {});
        }
      } catch {
        // never interfere with page fetch
      }
      return resp;
    };
  }

  let lastHref = window.location.href;
  function notifyRouteChange() {
    if (window.location.href !== lastHref) {
      lastHref = window.location.href;
      emit(MSG_ROUTE, { url: lastHref });
    }
  }

  try {
    const origPushState = history.pushState;
    if (typeof origPushState === 'function') {
      history.pushState = function (...args) {
        const res = origPushState.apply(this, args);
        notifyRouteChange();
        return res;
      };
    }
    const origReplaceState = history.replaceState;
    if (typeof origReplaceState === 'function') {
      history.replaceState = function (...args) {
        const res = origReplaceState.apply(this, args);
        notifyRouteChange();
        return res;
      };
    }
  } catch {
    // ignore
  }
  window.addEventListener('popstate', notifyRouteChange);
  window.addEventListener('hashchange', notifyRouteChange);
})();
