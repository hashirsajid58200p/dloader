// Dloader MAIN-world read-only platform extractor (YouTube, Instagram, Facebook, TikTok, X)
// Dispatches structured media payloads via window.postMessage to the isolated content script.

(function () {
  if (window.__dloaderPageHookLoaded) return;
  window.__dloaderPageHookLoaded = true;

  const MSG_TYPE = 'DLOADER_PLATFORM_MEDIA';

  function emit(payload) {
    try {
      window.postMessage({ type: MSG_TYPE, payload }, '*');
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

  // ----- YouTube PlayerResponse extraction -----
  function extractYoutubePlayerResponse(data) {
    if (!data || !data.streamingData || !data.videoDetails) return;
    const vd = data.videoDetails;
    const sd = data.streamingData;
    const videoId = vd.videoId;
    if (!videoId) return;

    const duration = parseInt(vd.lengthSeconds || '0', 10) || 0;
    const thumbs = vd.thumbnail?.thumbnails || [];
    const thumbnail = thumbs.length > 0
      ? thumbs[thumbs.length - 1].url
      : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

    const progressive = (sd.formats || []).filter((f) => f.url);
    const adaptive = (sd.adaptiveFormats || []).filter((f) => f.url);

    // Best AAC/M4A audio and best Opus/WebM audio for pairing with adaptive video tracks
    const audios = adaptive
      .filter((f) => (f.mimeType || '').startsWith('audio/'))
      .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));

    const bestMp4Audio = audios.find((a) => (a.mimeType || '').includes('audio/mp4')) || audios[0] || null;
    const bestWebmAudio = audios.find((a) => (a.mimeType || '').includes('audio/webm')) || audios[0] || null;

    const formatsMap = new Map();

    // Progressive formats (direct MP4 with audio included — usually 360p/720p)
    for (const f of progressive) {
      const h = f.height || 0;
      const key = `v_${h}`;
      formatsMap.set(key, {
        url: f.url,
        audioUrl: null,
        height: h,
        width: f.width || 0,
        bandwidth: f.bitrate || 0,
        fps: f.fps || 0,
        label: f.qualityLabel || resolutionLabel(h),
        ext: 'mp4',
        protocol: 'direct',
        hasVideo: true,
        hasAudio: true,
        sizeBytes: parseInt(f.contentLength || '0', 10) || 0
      });
    }

    // Adaptive high-res video formats (720p, 1080p, 1440p, 2160p) paired with matching audio
    const adaptiveVideos = adaptive.filter((f) => (f.mimeType || '').startsWith('video/'));
    for (const f of adaptiveVideos) {
      const h = f.height || 0;
      if (h < 240) continue;
      const isMp4 = (f.mimeType || '').includes('video/mp4');
      const key = `v_${h}`;
      const existing = formatsMap.get(key);
      // Prefer MP4 (AVC/H.264 or AV1 in MP4) over WebM at same height for universal playback
      if (existing && existing.protocol === 'direct') continue;
      if (existing && existing.ext === 'mp4' && !isMp4) continue;
      if (existing && existing.ext === (isMp4 ? 'mp4' : 'webm') && (existing.bandwidth || 0) >= (f.bitrate || 0)) continue;

      const audio = isMp4 ? bestMp4Audio : bestWebmAudio;
      const vBytes = parseInt(f.contentLength || '0', 10) || 0;
      const aBytes = parseInt(audio?.contentLength || '0', 10) || 0;

      formatsMap.set(key, {
        url: f.url,
        audioUrl: audio ? audio.url : null,
        height: h,
        width: f.width || 0,
        bandwidth: f.bitrate || 0,
        fps: f.fps || 0,
        label: f.qualityLabel || resolutionLabel(h),
        ext: isMp4 ? 'mp4' : 'webm',
        protocol: audio ? 'split' : 'direct',
        hasVideo: true,
        hasAudio: true,
        sizeBytes: vBytes + aBytes
      });
    }

    const formats = Array.from(formatsMap.values());

    if (bestMp4Audio) {
      formats.push({
        url: bestMp4Audio.url,
        audioUrl: null,
        height: 0,
        width: 0,
        bandwidth: bestMp4Audio.bitrate || 128000,
        label: 'Audio',
        ext: (bestMp4Audio.mimeType || '').includes('webm') ? 'webm' : 'm4a',
        protocol: 'direct',
        hasVideo: false,
        hasAudio: true,
        sizeBytes: parseInt(bestMp4Audio.contentLength || '0', 10) || 0
      });
    }

    // Extract caption/subtitle tracks if present
    const captions = (data.captions?.playerCaptionsTracklistRenderer?.captionTracks || [])
      .slice(0, 6)
      .map((c) => ({
        url: c.baseUrl ? `${c.baseUrl}&fmt=vtt` : '',
        label: c.name?.simpleText || c.languageCode || 'Subtitles',
        lang: c.languageCode || ''
      }))
      .filter((c) => c.url);

    if (formats.length === 0) return;

    emit({
      dedupKey: `youtube_${videoId}`,
      sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
      host: 'youtube.com',
      title: vd.title || document.title || 'YouTube Video',
      thumbnail,
      duration,
      protocol: formats.some((f) => f.protocol === 'split') ? 'split' : 'direct',
      formats,
      subtitles: captions
    });
  }

  // ----- Instagram / Facebook JSON payload extraction -----
  function scanSocialJson(obj, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 9) return;

    // Instagram video_versions array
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
        emit({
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

    // Facebook HD / SD progressive playable URLs
    const fbHd = obj.browser_native_hd_url || obj.playable_url_quality_hd;
    const fbSd = obj.browser_native_sd_url || obj.playable_url;
    if (fbHd || fbSd) {
      const formats = [];
      if (fbHd) {
        formats.push({
          url: fbHd,
          height: 1080,
          label: 'HD',
          ext: 'mp4',
          protocol: 'direct',
          hasVideo: true,
          hasAudio: true
        });
      }
      if (fbSd && fbSd !== fbHd) {
        formats.push({
          url: fbSd,
          height: 480,
          label: 'SD',
          ext: 'mp4',
          protocol: 'direct',
          hasVideo: true,
          hasAudio: true
        });
      }
      if (formats.length > 0) {
        const id = obj.id || obj.video_id || (fbHd || fbSd).slice(-24);
        emit({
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

  // Non-destructive fetch read-only hook for player/graphql JSON responses
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = async function (...args) {
      const resp = await origFetch.apply(this, args);
      try {
        const url = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
        const ct = resp.headers?.get('content-type') || '';
        if (ct.includes('json')) {
          if (url.includes('/youtubei/v1/player')) {
            resp.clone().json().then(extractYoutubePlayerResponse).catch(() => {});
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

  // Check initial YouTube player response on load & SPA navigation
  function checkInitialYoutube() {
    try {
      if (window.ytInitialPlayerResponse) {
        extractYoutubePlayerResponse(window.ytInitialPlayerResponse);
      }
    } catch {
      // ignore
    }
  }

  if (window.location.hostname.includes('youtube.com')) {
    checkInitialYoutube();
    window.addEventListener('yt-navigate-finish', () => {
      setTimeout(checkInitialYoutube, 600);
    });
    setTimeout(checkInitialYoutube, 1500);
  }
})();
