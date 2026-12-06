// Dloader v3.0 — Background Coordinator (Native Companion + Persistent Browser Fallback + Live Badge + Notifications)

import {
  DEFAULT_SETTINGS,
  createId,
  formatBytes,
  sanitizeFilename
} from '../shared/schema.js';
import { clearAllSessionRules, clearHeaderRules, registerHeaderRules } from './dnr.js';
import {
  clearTabMedia,
  getSettings,
  getTabMedia,
  initSniffer,
  setTabMeta,
  upsertTabMedia
} from './sniffer.js';
import { extractYoutubeVideoId, fetchFullYoutubeMedia } from './youtube.js';
import {
  attachNativeJobCallbacks,
  cancelNativeDownload,
  extractViaNative,
  fetchNativeJobs,
  openNativePath,
  pauseNativeDownload,
  pingNativeHost,
  resumeNativeDownload,
  startNativeDownload
} from './native.js';

const IS_FIREFOX = typeof __IS_FIREFOX__ !== 'undefined' ? __IS_FIREFOX__ : (typeof chrome.offscreen === 'undefined');

const QUEUE_KEY = 'dloader_queue';
const HISTORY_KEY = 'dloader_history';
const SETTINGS_KEY = 'dloader_settings';
const OFFSCREEN_URL = 'offscreen.html';
const MANAGER_URL = 'manager.html';

let offscreenCreating = null;
const notificationPaths = new Map(); // notificationId -> { filePath, downloadId }

initSniffer();

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get(SETTINGS_KEY);
  if (!existing[SETTINGS_KEY]) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: DEFAULT_SETTINGS });
  }
  await clearAllSessionRules();
  pingNativeHost(true).catch(() => {});
});

// Probe Native Companion and restore any persisted resumable jobs on startup
pingNativeHost(false)
  .then((st) => {
    if (st?.connected) syncPersistedNativeJobs().catch(() => {});
  })
  .catch(() => {});

// ----- Queue, History & Live Toolbar Progress Badge -----

async function getQueue() {
  const res = await chrome.storage.session.get(QUEUE_KEY);
  return Array.isArray(res[QUEUE_KEY]) ? res[QUEUE_KEY] : [];
}

async function saveQueue(queue) {
  await chrome.storage.session.set({ [QUEUE_KEY]: queue });
  await syncGlobalDownloadBadge(queue);
}

async function updateJob(jobId, patch) {
  const queue = await getQueue();
  const idx = queue.findIndex((j) => j.id === jobId);
  if (idx === -1) return null;
  queue[idx] = { ...queue[idx], ...patch, updatedAt: Date.now() };
  await saveQueue(queue);
  return queue[idx];
}

async function syncGlobalDownloadBadge(queue) {
  try {
    const active = queue.filter((j) => j.status === 'downloading' || j.status === 'muxing');
    const waiting = queue.filter((j) => j.status === 'waiting');
    if (active.length > 0) {
      const avg = Math.round(active.reduce((sum, j) => sum + (j.progress || 0), 0) / active.length);
      await chrome.action.setBadgeBackgroundColor({ color: '#F05818' });
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({ color: '#FFFFFF' });
      }
      await chrome.action.setBadgeText({ text: `${Math.min(99, Math.max(1, avg))}%` });
    } else if (waiting.length > 0) {
      await chrome.action.setBadgeBackgroundColor({ color: '#F0B020' });
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({ color: '#141416' });
      }
      await chrome.action.setBadgeText({ text: '…' });
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch {
    // ignore
  }
}

async function flashBadge(text, color) {
  try {
    await chrome.action.setBadgeBackgroundColor({ color });
    if (chrome.action.setBadgeTextColor) {
      await chrome.action.setBadgeTextColor({ color: '#FFFFFF' });
    }
    await chrome.action.setBadgeText({ text });
    setTimeout(async () => {
      const q = await getQueue();
      await syncGlobalDownloadBadge(q);
    }, 4500);
  } catch {
    // ignore
  }
}

function sendNotification(title, message, meta = null) {
  if (!chrome.notifications?.create) return;
  const id = createId('notif');
  if (meta) notificationPaths.set(id, meta);
  try {
    chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title,
      message
    });
  } catch {
    // ignore
  }
}

if (chrome.notifications?.onClicked) {
  chrome.notifications.onClicked.addListener((notifId) => {
    const meta = notificationPaths.get(notifId);
    notificationPaths.delete(notifId);
    if (!meta) return;
    if (meta.filePath) {
      openNativePath(meta.filePath, true);
    } else if (meta.downloadId) {
      chrome.downloads.show(meta.downloadId);
    }
  });
}

async function getHistory() {
  const res = await chrome.storage.local.get(HISTORY_KEY);
  return Array.isArray(res[HISTORY_KEY]) ? res[HISTORY_KEY] : [];
}

async function addHistoryEntry(entry) {
  const history = await getHistory();
  history.unshift({
    id: entry.id || createId('hist'),
    downloadId: entry.downloadId || null,
    filePath: entry.filePath || '',
    filename: entry.filename,
    title: entry.title,
    quality: entry.quality || '',
    ext: entry.ext || 'mp4',
    sizeBytes: entry.sizeBytes || 0,
    host: entry.host || '',
    sourceUrl: entry.sourceUrl || '',
    engine: entry.engine || 'browser',
    completedAt: Date.now()
  });
  if (history.length > 80) history.length = 80;
  await chrome.storage.local.set({ [HISTORY_KEY]: history });
}

// ----- Chrome Offscreen & Firefox Persistent Manager Tab -----

async function ensureOffscreenDocument() {
  if (IS_FIREFOX || !chrome.offscreen) return;
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)]
  });
  if (contexts.length > 0) return;

  if (offscreenCreating) {
    await offscreenCreating;
    return;
  }

  offscreenCreating = chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['BLOBS', 'DOM_PARSER'],
    justification: 'Download and remux HLS/DASH and split video+audio streams.'
  });
  try {
    await offscreenCreating;
  } finally {
    offscreenCreating = null;
  }
}

async function ensureManagerTab(focus = false) {
  const targetUrl = chrome.runtime.getURL(MANAGER_URL);
  const existing = await chrome.tabs.query({ url: targetUrl });
  if (existing.length > 0) {
    if (focus) await chrome.tabs.update(existing[0].id, { active: true });
    return existing[0];
  }
  const tab = await chrome.tabs.create({ url: targetUrl, active: focus });
  // Give manager page a moment to mount its message listener
  await new Promise((r) => setTimeout(r, 450));
  return tab;
}

async function saveProcessedBlob(jobId, { blobUrl, filename, sizeBytes }) {
  try {
    const downloadId = await chrome.downloads.download({
      url: blobUrl,
      filename,
      saveAs: false,
      conflictAction: 'uniquify'
    });
    await updateJob(jobId, {
      downloadId,
      filename,
      totalBytes: sizeBytes || 0,
      progress: 99,
      status: 'downloading'
    });
    return { ok: true, downloadId };
  } catch (err) {
    await updateJob(jobId, {
      status: 'error',
      error: err?.message || 'Failed to save file'
    });
    await clearHeaderRules(jobId);
    return { ok: false, error: err?.message };
  }
}

let directPollTimer = null;
const directSpeedSamples = new Map(); // downloadId -> { bytes, time }

function ensureDirectDownloadPoller() {
  if (directPollTimer) return;
  directPollTimer = setInterval(async () => {
    const queue = await getQueue();
    const activeDirect = queue.filter(
      (j) => j.engine === 'browser' && j.downloadId != null && j.status === 'downloading' && j.progress < 99
    );
    if (activeDirect.length === 0) {
      clearInterval(directPollTimer);
      directPollTimer = null;
      directSpeedSamples.clear();
      return;
    }

    const now = Date.now();
    for (const job of activeDirect) {
      try {
        const [item] = await chrome.downloads.search({ id: job.downloadId });
        if (!item || item.state === 'complete') continue;

        const recv = item.bytesReceived || 0;
        const tot = item.totalBytes > 0 ? item.totalBytes : (job.totalBytes || 0);
        const pct = tot > 0 ? Math.min(99, Math.round((recv / tot) * 100)) : job.progress;

        const prev = directSpeedSamples.get(job.downloadId);
        let speedBps = job.speedBps || 0;
        if (prev && now > prev.time && recv >= prev.bytes) {
          speedBps = Math.round(((recv - prev.bytes) * 1000) / (now - prev.time));
        }
        directSpeedSamples.set(job.downloadId, { bytes: recv, time: now });

        const eta = speedBps > 0 && tot > recv ? Math.round((tot - recv) / speedBps) : 0;
        await updateJob(job.id, {
          progress: pct,
          downloadedBytes: recv,
          totalBytes: tot,
          speedBps,
          eta
        });
      } catch {
        // ignore transient search errors
      }
    }
  }, 500);
}

const universalExtractCache = new Map(); // tabId -> lastUrl

function createNativeJobCallbacks(jobId, fallbackFilename, fallbackTotal = 0, fallbackCtx = null) {
  return {
    onProgress(p) {
      updateJob(jobId, {
        status: p.status || 'downloading',
        progress: p.progress ?? 0,
        speedBps: p.speedBps ?? 0,
        eta: p.eta ?? 0,
        downloadedBytes: p.downloadedBytes ?? 0,
        totalBytes: p.totalBytes ?? fallbackTotal,
        segmentsDone: p.segmentsDone ?? 0,
        segmentsTotal: p.segmentsTotal ?? 0,
        error: p.error || ''
      }).catch(() => {});
    },
    async onFallbackBrowser(reason) {
      if (!fallbackCtx || !fallbackCtx.format?.url) {
        await updateJob(jobId, { status: 'error', speedBps: 0, eta: 0, error: reason || 'Host unreachable' });
        return;
      }
      const isStrictNative =
        fallbackCtx.format.protocol === 'native' ||
        fallbackCtx.format.protocol === 'native_mp3' ||
        fallbackCtx.format.protocol === 'native_audio';
      if (isStrictNative) {
        // Native-only webpage URL cannot be directly fetched by browser fallback without a stream URL
        await updateJob(jobId, {
          status: 'error',
          speedBps: 0,
          eta: 0,
          error: reason || 'Enable Proxy URL in Settings for VPN'
        });
        return;
      }
      await updateJob(jobId, { engine: 'browser', status: 'downloading', progress: 0, error: '' });
      await runBrowserDownloadJob(jobId, fallbackCtx);
    },
    async onComplete(info) {
      const done = await updateJob(jobId, {
        status: 'completed',
        progress: 100,
        speedBps: 0,
        eta: 0,
        error: '',
        filename: info.filename || fallbackFilename,
        filePath: info.filePath || '',
        totalBytes: info.sizeBytes || fallbackTotal
      });
      if (done) {
        await addHistoryEntry(done);
        flashBadge('✓', '#16A34A');
        const sz = formatBytes(done.totalBytes);
        sendNotification('Download complete', `${done.filename}${sz ? ` (${sz})` : ''}`, { filePath: done.filePath });
      }
    },
    async onError(error) {
      await updateJob(jobId, { status: 'error', speedBps: 0, eta: 0, error });
      flashBadge('!', '#DC2626');
      sendNotification('Download failed', `${fallbackFilename}: ${error}`);
    }
  };
}

async function syncPersistedNativeJobs() {
  const remoteJobs = await fetchNativeJobs();
  if (!remoteJobs) return;
  const queue = await getQueue();
  let changed = false;

  for (const [jid, rj] of Object.entries(remoteJobs)) {
    const idx = queue.findIndex((j) => j.id === jid);
    if (idx === -1) {
      // Restore jobs persisted across Firefox restart / reboot
      if (rj.status === 'completed') continue;
      queue.unshift({
        id: jid,
        title: rj.title || rj.filename || 'Video',
        filename: rj.filename || 'video.mp4',
        quality: rj.quality || '',
        ext: rj.ext || 'mp4',
        host: rj.host || '',
        sourceUrl: '',
        protocol: 'native',
        engine: 'native',
        status: rj.status || 'paused',
        progress: rj.progress || 0,
        speedBps: rj.speedBps || 0,
        eta: rj.eta || 0,
        downloadedBytes: rj.downloadedBytes || 0,
        totalBytes: rj.totalBytes || 0,
        segmentsDone: rj.segmentsDone || 0,
        segmentsTotal: rj.segmentsTotal || 0,
        downloadId: null,
        filePath: rj.filePath || '',
        error: rj.error || '',
        createdAt: Math.round((rj.updatedAt || Date.now() / 1000) * 1000)
      });
      changed = true;
    } else {
      const cur = queue[idx];
      if (cur.engine === 'native' && (cur.status !== rj.status || cur.progress !== rj.progress)) {
        queue[idx] = {
          ...cur,
          status: rj.status || cur.status,
          progress: rj.progress ?? cur.progress,
          speedBps: rj.speedBps ?? 0,
          eta: rj.eta ?? 0,
          downloadedBytes: rj.downloadedBytes ?? cur.downloadedBytes,
          totalBytes: rj.totalBytes || cur.totalBytes,
          filePath: rj.filePath || cur.filePath,
          error: rj.error || ''
        };
        changed = true;
      }
    }

    if (rj.status === 'downloading' || rj.status === 'muxing' || rj.status === 'waiting') {
      attachNativeJobCallbacks(jid, createNativeJobCallbacks(jid, rj.filename || 'video.mp4', rj.totalBytes || 0));
    }
  }

  if (changed) {
    if (queue.length > 30) queue.length = 30;
    await saveQueue(queue);
  }
}

// ----- Unified Download Dispatcher (Native Companion -> Persistent Browser Fallback) -----

async function startDownloadJob({ media, format }) {
  const settings = await getSettings();
  const nativeStatus = await pingNativeHost(false);
  const jobId = createId('job');
  const filename = sanitizeFilename(media.title, format.label, format.ext || 'mp4');

  const isNativeFormat =
    format.protocol === 'native' ||
    format.protocol === 'native_mp3' ||
    format.protocol === 'native_audio';

  const shouldUseNative =
    nativeStatus.connected &&
    (isNativeFormat ||
      format.protocol === 'hls' ||
      format.protocol === 'split' ||
      format.protocol === 'mp3' ||
      media.host === 'youtube.com');

  const job = {
    id: jobId,
    title: media.title || 'Video',
    filename,
    quality: format.label || '',
    ext: format.ext || 'mp4',
    host: media.host || '',
    sourceUrl: format.url || media.sourceUrl,
    protocol: format.protocol || 'direct',
    engine: shouldUseNative ? 'native' : 'browser',
    status: 'downloading',
    progress: 0,
    speedBps: 0,
    eta: 0,
    downloadedBytes: 0,
    totalBytes: format.sizeBytes || 0,
    segmentsDone: 0,
    segmentsTotal: 0,
    downloadId: null,
    filePath: '',
    error: '',
    headers: media.headers || {},
    format,
    media,
    createdAt: Date.now()
  };

  const queue = await getQueue();
  queue.unshift(job);
  if (queue.length > 30) queue.length = 30;
  await saveQueue(queue);

  // Path 1: Native Companion (yt-dlp + ffmpeg + optional aria2c) -> Full speed, zero 403, resumable!
  const browserCtx = { media, format, filename, settings };
  if (shouldUseNative) {
    const targetUrl = isNativeFormat ? (media.sourceUrl || format.url) : format.url;
    const started = await startNativeDownload(
      {
        jobId,
        url: targetUrl,
        filename,
        title: media.title || 'Video',
        host: media.host || '',
        format,
        headers: media.headers || {},
        proxy: settings.proxyUrl || '',
        threads: settings.threads || 8
      },
      createNativeJobCallbacks(jobId, filename, job.totalBytes, browserCtx)
    );
    if (started) return { success: true, jobId, engine: 'native' };
  }

  // If format strictly required native companion and companion is offline, give clear actionable error
  if (isNativeFormat && !nativeStatus.connected) {
    const errMsg = 'Install Dloader Companion for YouTube HD/4K';
    await updateJob(jobId, { status: 'error', error: errMsg });
    return { success: false, error: errMsg };
  }

  return await runBrowserDownloadJob(jobId, browserCtx);
}

async function runBrowserDownloadJob(jobId, { media, format, filename, settings }) {
  // Path 2: Browser Engine (runs inside Firefox/Chrome VPN with exact session cookies & headers!)
  const targetUrls = [format.url, format.audioUrl, media.sourceUrl].filter(Boolean);
  await registerHeaderRules(jobId, targetUrls, media.headers || {});

  const isDirect = format.protocol === 'direct' && !format.audioUrl;
  if (isDirect) {
    try {
      const downloadId = await chrome.downloads.download({
        url: format.url,
        filename,
        saveAs: false,
        conflictAction: 'uniquify'
      });
      await updateJob(jobId, { downloadId, engine: 'browser', status: 'downloading', error: '' });
      ensureDirectDownloadPoller();
    } catch (err) {
      await clearHeaderRules(jobId);
      await updateJob(jobId, { status: 'error', error: err?.message || 'Download failed to start' });
    }
    return { success: true, jobId, engine: 'browser' };
  }

  // Browser-mode HLS / Split / MP3:
  // On Firefox, run inside persistent manager.html tab so Firefox's 30s Event Page kill timer NEVER drops it!
  if (IS_FIREFOX) {
    try {
      await ensureManagerTab(false);
      await chrome.runtime.sendMessage({
        target: 'manager_worker',
        action: 'START_WORKER_DOWNLOAD',
        jobId,
        filename,
        format,
        headers: media.headers || {},
        threads: settings.threads || 8
      });
      return { success: true, jobId, engine: 'browser' };
    } catch (err) {
      await clearHeaderRules(jobId);
      await updateJob(jobId, { status: 'error', error: err?.message || 'Worker start failed' });
      return { success: false, error: err?.message };
    }
  }

  // On Chrome, delegate to Offscreen Document
  try {
    await ensureOffscreenDocument();
    await chrome.runtime.sendMessage({
      target: 'offscreen',
      action: 'START_OFFSCREEN_DOWNLOAD',
      jobId,
      filename,
      format,
      headers: media.headers || {},
      threads: settings.threads || 8
    });
    return { success: true, jobId, engine: 'browser' };
  } catch (err) {
    await clearHeaderRules(jobId);
    await updateJob(jobId, { status: 'error', error: err?.message || 'Offscreen processor failed' });
    return { success: false, error: err?.message };
  }
}

async function startThumbnailDownload(title, thumb, headers = {}) {
  if (!thumb?.url) return { success: false, error: 'Missing thumbnail URL' };
  const ext = thumb.ext || 'jpg';
  const filename = sanitizeFilename(title || 'video', thumb.label || 'thumbnail', ext);
  let targetUrl = thumb.url;

  // Verify YouTube maxresdefault exists; fall back to hqdefault if 404
  if (thumb.fallbackUrl && targetUrl.includes('maxresdefault.jpg')) {
    try {
      const head = await fetch(targetUrl, { method: 'HEAD' });
      if (!head.ok) targetUrl = thumb.fallbackUrl;
    } catch {
      targetUrl = thumb.fallbackUrl;
    }
  }

  const ruleId = createId('thumb');
  if (targetUrl.startsWith('http') && headers && (headers.referer || headers.origin)) {
    await registerHeaderRules(ruleId, [targetUrl], headers).catch(() => {});
  }
  try {
    const downloadId = await chrome.downloads.download({
      url: targetUrl,
      filename,
      saveAs: false,
      conflictAction: 'uniquify'
    });
    setTimeout(() => clearHeaderRules(ruleId).catch(() => {}), 8000);
    return { success: true, downloadId };
  } catch (err) {
    await clearHeaderRules(ruleId).catch(() => {});
    return { success: false, error: err?.message || 'Thumbnail download failed' };
  }
}

async function startSubtitleDownload(title, sub) {
  const ext = sub.url.toLowerCase().includes('.srt') ? 'srt' : 'vtt';
  const filename = sanitizeFilename(title, sub.label || sub.lang || 'sub', ext);
  const downloadId = await chrome.downloads.download({
    url: sub.url,
    filename,
    saveAs: false,
    conflictAction: 'uniquify'
  });
  return { success: true, downloadId };
}

function revokeWorkerBlob(jobId) {
  chrome.runtime.sendMessage({
    target: IS_FIREFOX ? 'manager_worker' : 'offscreen',
    action: 'REVOKE_BLOB_URL',
    jobId
  }).catch(() => {});
}

chrome.downloads.onChanged.addListener(async (delta) => {
  const queue = await getQueue();
  const job = queue.find((j) => j.downloadId === delta.id);
  if (!job) return;

  if (delta.state?.current === 'complete') {
    const [dlItem] = await chrome.downloads.search({ id: delta.id });
    const sizeBytes = dlItem?.fileSize > 0 ? dlItem.fileSize : job.totalBytes || job.downloadedBytes;
    const completed = await updateJob(job.id, {
      status: 'completed',
      progress: 100,
      speedBps: 0,
      totalBytes: sizeBytes
    });
    await clearHeaderRules(job.id);
    if (completed) {
      await addHistoryEntry(completed);
      flashBadge('✓', '#16A34A');
      const sz = formatBytes(sizeBytes);
      sendNotification('Download complete', `${completed.filename}${sz ? ` (${sz})` : ''}`, { downloadId: delta.id });
    }
    revokeWorkerBlob(job.id);
  } else if (delta.state?.current === 'interrupted') {
    const err = delta.error?.current || 'Download interrupted';
    await updateJob(job.id, { status: 'error', speedBps: 0, error: err });
    await clearHeaderRules(job.id);
    flashBadge('!', '#DC2626');
    sendNotification('Download failed', `${job.filename}: ${err}`);
    revokeWorkerBlob(job.id);
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'QUICK_DOWNLOAD') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  const mediaList = await getTabMedia(tab.id);
  const first = mediaList.find((m) => !m.isDrm && m.formats?.length > 0);
  if (!first) return;
  await startDownloadJob({ media: first, format: first.formats[0] });
});

async function extractYoutubeBestForTab(tabId, url, videoId, pageResponse = null, playerJsUrl = '') {
  const settings = await getSettings();
  const nativeMedia = await extractViaNative(url || `https://www.youtube.com/watch?v=${videoId}`, {}, settings.proxyUrl || '');
  if (nativeMedia) {
    await upsertTabMedia(tabId, { ...nativeMedia, host: 'youtube.com' });
    return nativeMedia;
  }
  const fallback = await fetchFullYoutubeMedia(videoId, pageResponse, playerJsUrl);
  if (fallback) {
    await upsertTabMedia(tabId, fallback);
  }
  return fallback;
}

async function triggerUniversalNativeExtract(tabId, pageUrl, force = false) {
  if (tabId == null || !pageUrl || !pageUrl.startsWith('http')) return;
  if (extractYoutubeVideoId(pageUrl)) return; // YouTube handled separately
  if (!force && universalExtractCache.get(tabId) === pageUrl) return;
  universalExtractCache.set(tabId, pageUrl);

  const settings = await getSettings();
  const status = await pingNativeHost(false);
  if (!status?.connected) return;

  const nativeMedia = await extractViaNative(pageUrl, { referer: pageUrl }, settings.proxyUrl || '').catch(() => null);
  if (nativeMedia && nativeMedia.formats?.length > 0) {
    await upsertTabMedia(tabId, nativeMedia);
  }
}

// ----- Runtime Message Router -----

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen' || msg.target === 'manager_worker') return false;

  (async () => {
    switch (msg.action) {
      case 'PAGE_META_UPDATE': {
        if (sender.tab?.id != null) {
          const pUrl = msg.pageUrl || sender.tab.url;
          await setTabMeta(sender.tab.id, {
            title: msg.title,
            thumbnail: msg.thumbnail,
            duration: msg.duration,
            isDrm: msg.isDrm,
            subtitles: msg.subtitles,
            pageUrl: pUrl
          });
          if (msg.hasVideo && !msg.isDrm && pUrl) {
            triggerUniversalNativeExtract(sender.tab.id, pUrl, false).catch(() => {});
          }
        }
        sendResponse({ ok: true });
        return;
      }

      case 'REPORT_PLATFORM_MEDIA': {
        if (sender.tab?.id != null && msg.media) {
          await upsertTabMedia(sender.tab.id, msg.media);
        }
        sendResponse({ ok: true });
        return;
      }

      case 'REPORT_YOUTUBE_RAW': {
        if (sender.tab?.id != null && msg.videoId) {
          await extractYoutubeBestForTab(
            sender.tab.id,
            sender.tab.url,
            msg.videoId,
            msg.playerResponse,
            msg.playerJsUrl || ''
          );
        }
        sendResponse({ ok: true });
        return;
      }

      case 'CLEAR_TAB_MEDIA': {
        if (sender.tab?.id != null) {
          await clearTabMedia(sender.tab.id);
          await chrome.storage.session.remove([`split_yt_${sender.tab.id}`, `split_meta_${sender.tab.id}`]);
          if (msg.url) await setTabMeta(sender.tab.id, { pageUrl: msg.url });
        }
        sendResponse({ ok: true });
        return;
      }

      case 'GET_MY_TAB_MEDIA': {
        const tabId = sender.tab?.id;
        if (tabId == null) {
          sendResponse({ media: [], activeJobs: [] });
          return;
        }
        let media = await getTabMedia(tabId);
        const ytVid = extractYoutubeVideoId(sender.tab?.url || '');
        const needsYt = ytVid && (
          media.length === 0 ||
          (media[0]?.formats || []).filter((f) => f.hasVideo !== false).length <= 1
        );
        if (needsYt) {
          await extractYoutubeBestForTab(tabId, sender.tab?.url, ytVid);
          media = await getTabMedia(tabId);
        }
        const queue = await getQueue();
        const activeJobs = queue.filter((j) => j.status === 'downloading' || j.status === 'muxing' || j.status === 'paused');
        sendResponse({ media, activeJobs });
        return;
      }

      case 'GET_TAB_STATE': {
        const tabId = msg.tabId;
        await syncPersistedNativeJobs().catch(() => {});
        const [media, queue, history, settings, nativeStatus] = await Promise.all([
          getTabMedia(tabId),
          getQueue(),
          getHistory(),
          getSettings(),
          pingNativeHost(false)
        ]);
        sendResponse({ media, queue, history, settings, nativeStatus });
        return;
      }

      case 'PING_NATIVE': {
        const nativeStatus = await pingNativeHost(true);
        sendResponse({ ok: true, nativeStatus });
        return;
      }

      case 'OPEN_MANAGER': {
        await ensureManagerTab(true);
        sendResponse({ ok: true });
        return;
      }

      case 'RESCAN_TAB': {
        const tabId = msg.tabId;
        if (tabId != null) {
          try {
            const tab = await chrome.tabs.get(tabId);
            const ytVid = extractYoutubeVideoId(tab?.url || '');
            if (ytVid) {
              await extractYoutubeBestForTab(tabId, tab.url, ytVid);
            } else if (tab?.url && tab.url.startsWith('http')) {
              await triggerUniversalNativeExtract(tabId, tab.url, true);
            }
          } catch {
            // ignore
          }
          try {
            await chrome.tabs.sendMessage(tabId, { action: 'COLLECT_PAGE_MEDIA' });
          } catch {
            // ignore on privileged tabs
          }
          const media = await getTabMedia(tabId);
          sendResponse({ ok: true, media });
        } else {
          sendResponse({ ok: false, media: [] });
        }
        return;
      }

      case 'START_DOWNLOAD': {
        const res = await startDownloadJob({ media: msg.media, format: msg.format });
        sendResponse(res);
        return;
      }

      case 'QUICK_DOWNLOAD_BEST': {
        const tabId = sender.tab?.id ?? msg.tabId;
        const mediaList = await getTabMedia(tabId);
        const first = mediaList.find((m) => !m.isDrm && m.formats?.length > 0);
        if (!first) {
          sendResponse({ success: false, error: 'No downloadable video detected' });
          return;
        }
        const res = await startDownloadJob({ media: first, format: first.formats[0] });
        sendResponse(res);
        return;
      }

      case 'DOWNLOAD_SUBTITLE': {
        const res = await startSubtitleDownload(msg.title, msg.subtitle);
        sendResponse(res);
        return;
      }

      case 'DOWNLOAD_THUMBNAIL': {
        const res = await startThumbnailDownload(msg.title, msg.thumbnail, msg.headers || {});
        sendResponse(res);
        return;
      }

      case 'PAUSE_JOB': {
        const queue = await getQueue();
        const job = queue.find((j) => j.id === msg.jobId);
        if (job) {
          if (job.engine === 'native') {
            await pauseNativeDownload(job.id);
          } else if (job.protocol === 'direct' && job.downloadId) {
            await chrome.downloads.pause(job.downloadId).catch(() => {});
          } else {
            chrome.runtime.sendMessage({
              target: IS_FIREFOX ? 'manager_worker' : 'offscreen',
              action: 'PAUSE_OFFSCREEN_JOB',
              jobId: job.id
            }).catch(() => {});
          }
          await updateJob(job.id, { status: 'paused', speedBps: 0, eta: 0, error: '' });
        }
        sendResponse({ ok: true });
        return;
      }

      case 'RESUME_JOB': {
        const queue = await getQueue();
        const job = queue.find((j) => j.id === msg.jobId);
        if (job) {
          if (job.engine === 'native') {
            const settings = await getSettings();
            const fallbackPayload = job.sourceUrl
              ? {
                  url: job.sourceUrl,
                  filename: job.filename,
                  format: job.format,
                  headers: job.headers || {},
                  proxy: settings.proxyUrl || '',
                  threads: settings.threads || 8,
                  progress: job.progress || 0,
                  downloadedBytes: job.downloadedBytes || 0,
                  totalBytes: job.totalBytes || 0
                }
              : null;
            const resumed = await resumeNativeDownload(
              job.id,
              fallbackPayload,
              createNativeJobCallbacks(
                job.id,
                job.filename,
                job.totalBytes || 0,
                job.media && job.format ? { media: job.media, format: job.format, filename: job.filename, settings } : null
              )
            );
            if (resumed) {
              await updateJob(job.id, { status: 'downloading', error: '' });
            } else {
              await updateJob(job.id, { status: 'error', error: 'Companion offline — cannot resume' });
            }
          } else {
            if (job.protocol === 'direct' && job.downloadId) {
              await chrome.downloads.resume(job.downloadId).catch(() => {});
            } else {
              chrome.runtime.sendMessage({
                target: IS_FIREFOX ? 'manager_worker' : 'offscreen',
                action: 'RESUME_OFFSCREEN_JOB',
                jobId: job.id
              }).catch(() => {});
            }
            await updateJob(job.id, { status: 'downloading', error: '' });
          }
        }
        sendResponse({ ok: true });
        return;
      }

      case 'CANCEL_JOB': {
        const queue = await getQueue();
        const job = queue.find((j) => j.id === msg.jobId);
        if (job) {
          if (job.engine === 'native') {
            cancelNativeDownload(job.id);
          } else {
            if (job.downloadId) await chrome.downloads.cancel(job.downloadId).catch(() => {});
            chrome.runtime.sendMessage({
              target: IS_FIREFOX ? 'manager_worker' : 'offscreen',
              action: 'CANCEL_OFFSCREEN_JOB',
              jobId: job.id
            }).catch(() => {});
            await clearHeaderRules(job.id);
          }
          await saveQueue(queue.filter((j) => j.id !== job.id));
        }
        sendResponse({ ok: true });
        return;
      }

      case 'RETRY_JOB': {
        const queue = await getQueue();
        const job = queue.find((j) => j.id === msg.jobId);
        if (job && job.engine === 'native') {
          // Resume from preserved staging checkpoint instead of wiping progress!
          const settings = await getSettings();
          const resumed = await resumeNativeDownload(
            job.id,
            job.sourceUrl
              ? {
                  url: job.sourceUrl,
                  filename: job.filename,
                  format: job.format,
                  headers: job.headers || {},
                  proxy: settings.proxyUrl || '',
                  threads: settings.threads || 8,
                  progress: job.progress || 0,
                  downloadedBytes: job.downloadedBytes || 0,
                  totalBytes: job.totalBytes || 0
                }
              : null,
            createNativeJobCallbacks(
              job.id,
              job.filename,
              job.totalBytes || 0,
              job.media && job.format ? { media: job.media, format: job.format, filename: job.filename, settings } : null
            )
          );
          if (resumed) {
            await updateJob(job.id, { status: 'downloading', error: '' });
            sendResponse({ success: true, jobId: job.id });
            return;
          }
        }
        if (job && job.media && job.format) {
          await saveQueue(queue.filter((j) => j.id !== job.id));
          const res = await startDownloadJob({ media: job.media, format: job.format });
          sendResponse(res);
          return;
        }
        sendResponse({ success: false });
        return;
      }

      case 'CLEAR_COMPLETED_QUEUE': {
        const queue = await getQueue();
        const toRemove = queue.filter((j) => j.status === 'completed' || j.status === 'error');
        for (const j of toRemove) {
          if (j.engine === 'native') cancelNativeDownload(j.id);
        }
        await saveQueue(queue.filter((j) => j.status === 'downloading' || j.status === 'paused' || j.status === 'muxing' || j.status === 'waiting'));
        sendResponse({ ok: true });
        return;
      }

      case 'CLEAR_HISTORY': {
        await chrome.storage.local.set({ [HISTORY_KEY]: [] });
        sendResponse({ ok: true });
        return;
      }

      case 'OPEN_DOWNLOAD': {
        if (msg.filePath) {
          openNativePath(msg.filePath, false);
        } else if (msg.downloadId) {
          await chrome.downloads.open(msg.downloadId).catch(() => {});
        }
        sendResponse({ ok: true });
        return;
      }

      case 'SHOW_DOWNLOAD': {
        if (msg.filePath) {
          openNativePath(msg.filePath, true);
        } else if (msg.downloadId) {
          chrome.downloads.show(msg.downloadId);
        }
        sendResponse({ ok: true });
        return;
      }

      case 'SAVE_SETTINGS': {
        const prev = await getSettings();
        const next = { ...prev, ...(msg.patch || {}) };
        await chrome.storage.local.set({ [SETTINGS_KEY]: next });
        sendResponse({ ok: true, settings: next });
        return;
      }

      case 'OFFSCREEN_PROGRESS': {
        await updateJob(msg.jobId, {
          status: msg.status || 'downloading',
          progress: msg.progress ?? 0,
          speedBps: msg.speedBps ?? 0,
          downloadedBytes: msg.downloadedBytes ?? 0,
          totalBytes: msg.totalBytes ?? 0,
          segmentsDone: msg.segmentsDone ?? 0,
          segmentsTotal: msg.segmentsTotal ?? 0
        });
        sendResponse({ ok: true });
        return;
      }

      case 'OFFSCREEN_READY_FOR_SAVE': {
        const res = await saveProcessedBlob(msg.jobId, {
          blobUrl: msg.blobUrl,
          filename: msg.filename,
          sizeBytes: msg.sizeBytes
        });
        sendResponse(res);
        return;
      }

      case 'OFFSCREEN_ERROR': {
        await updateJob(msg.jobId, {
          status: 'error',
          speedBps: 0,
          error: msg.error || 'Download failed'
        });
        await clearHeaderRules(msg.jobId);
        flashBadge('!', '#DC2626');
        sendNotification('Download failed', msg.error || 'Stream download error');
        sendResponse({ ok: true });
        return;
      }

      default:
        sendResponse({ ok: false, error: 'Unknown action' });
    }
  })().catch((err) => {
    console.error('Dloader background error:', err);
    sendResponse({ ok: false, error: err?.message || 'Internal error' });
  });

  return true;
});
