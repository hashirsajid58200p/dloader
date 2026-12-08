// Dloader — Background Coordinator (Crash-Safe Storage, Engine Host Supervisor, Live Badge, Notifications)

import { STORAGE_KEYS } from '../shared/constants.js';
import {
  DEFAULT_SETTINGS,
  createId,
  formatBytes,
  sanitizeFilename
} from '../shared/schema.js';
import {
  addHistoryEntry,
  clearFinishedJobs,
  clearHistory,
  consumeNotificationMeta,
  deleteJob,
  findJobByDownloadId,
  getHistory,
  getJob,
  getSettings,
  listJobs,
  putJob,
  saveNotificationMeta,
  saveSettings,
  updateJobRecord
} from '../shared/storage.js';
import { clearAllSessionRules, clearHeaderRules, registerHeaderRules } from './dnr.js';
import {
  ensureEngineHost,
  ensureManagerTab,
  getHostHeartbeatState,
  isHeartbeatFresh,
  recordHostHeartbeat,
  sendToEngineHost,
  startHostWatchdog
} from './host-manager.js';
import {
  clearTabMedia,
  getTabMedia,
  initSniffer,
  setTabMeta,
  tabExtractedKey,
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

let directPollTimer = null;

initSniffer();

// ----- Lifecycle Hooks (Startup, Install, Host Respawn Recovery) -----

async function hasActiveWorkerJobs() {
  const jobs = await listJobs();
  return jobs.some(
    (j) =>
      j.engine === 'browser' &&
      (j.status === 'downloading' || j.status === 'muxing' || j.status === 'waiting')
  );
}

/**
 * Recovery pass invoked on browser startup, extension install/update, and engine host respawn.
 * Normalizes orphaned in-flight jobs to `paused` (`recovered: true`) while preserving their
 * OPFS + IndexedDB journal state for exact chunk-level resume.
 */
async function runRecoveryPass(reason = 'startup') {
  const jobs = await listJobs();
  const hostState = await getHostHeartbeatState();
  const liveWorkerJobs = new Set(
    isHeartbeatFresh(hostState) ? (hostState?.activeJobIds || []) : []
  );

  let hasUnfinishedWorkerJobs = false;

  for (const job of jobs) {
    if (job.status === 'downloading' || job.status === 'muxing' || job.status === 'waiting') {
      if (job.engine === 'browser' && job.stagedHandoff && job.downloadId != null) {
        // Reconcile a job that crashed right during final browser handoff
        try {
          const [dl] = await chrome.downloads.search({ id: job.downloadId });
          const expectedSize = job.expectedSize || job.totalBytes || 0;
          if (dl && dl.state === 'complete' && dl.exists !== false && (!expectedSize || dl.fileSize === expectedSize)) {
            const sizeBytes = dl.fileSize > 0 ? dl.fileSize : expectedSize;
            const completed = await updateJob(job.id, {
              status: 'completed',
              state: 'done',
              progress: 100,
              speedBps: 0,
              eta: 0,
              totalBytes: sizeBytes
            });
            await clearHeaderRules(job.id);
            sendToEngineHost({ action: 'CONFIRM_HANDOFF_COMPLETE', jobId: job.id, finalSizeBytes: sizeBytes }, { ensureAlive: true }).catch(() => {});
            if (completed) await addHistoryEntry(completed);
            continue;
          }
        } catch {
          // fall through to pause normalization (OPFS staging preserved!)
        }
      }

      if (job.engine === 'browser') {
        if (liveWorkerJobs.has(job.id)) {
          hasUnfinishedWorkerJobs = true;
          continue;
        }
        hasUnfinishedWorkerJobs = true;
      }

      // Crash-only normalization: any orphaned downloading/muxing/waiting job transitions cleanly to paused
      await updateJob(job.id, {
        status: 'paused',
        state: 'paused',
        speedBps: 0,
        eta: 0,
        recovered: true,
        error: reason === 'host_respawn' ? 'Engine host restarted — resume to continue' : ''
      });
    } else if (job.status === 'paused' && job.engine === 'browser') {
      hasUnfinishedWorkerJobs = true;
    }
  }

  const updatedJobs = await listJobs();
  await syncGlobalDownloadBadge(updatedJobs);

  if (hasUnfinishedWorkerJobs && reason !== 'host_respawn') {
    await ensureEngineHost().catch(() => {});
  }
}

async function handleBootstrap(reason) {
  const existing = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  if (!existing[STORAGE_KEYS.SETTINGS]) {
    await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: DEFAULT_SETTINGS });
  }
  await clearAllSessionRules();
  await runRecoveryPass(reason);

  const settings = await getSettings();
  if (settings.companion_enabled) {
    pingNativeHost(reason === 'installed')
      .then((st) => {
        if (st?.connected) syncPersistedNativeJobs().catch(() => {});
      })
      .catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(() => {
  handleBootstrap('installed').catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  handleBootstrap('startup').catch(() => {});
});

// Start lightweight host heartbeat watchdog while SW is awake
startHostWatchdog(hasActiveWorkerJobs, async () => {
  await runRecoveryPass('host_respawn');
});

// Re-attach direct download poller if SW woke up while direct downloads are in flight
listJobs()
  .then((jobs) => {
    const activeDirect = jobs.some(
      (j) => j.engine === 'browser' && j.downloadId != null && j.status === 'downloading' && j.progress < 99
    );
    if (activeDirect) ensureDirectDownloadPoller();
  })
  .catch(() => {});

// ----- Queue Helpers & Live Toolbar Progress Badge -----

async function updateJob(jobId, patch) {
  const updated = await updateJobRecord(jobId, patch);
  if (!updated) return null;
  const jobs = await listJobs();
  await syncGlobalDownloadBadge(jobs);
  return updated;
}

async function syncGlobalDownloadBadge(queue) {
  try {
    const active = queue.filter((j) => j.status === 'downloading' || j.status === 'muxing');
    const waiting = queue.filter((j) => j.status === 'waiting' || j.status === 'waiting_network');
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
      const q = await listJobs();
      await syncGlobalDownloadBadge(q);
    }, 4500);
  } catch {
    // ignore
  }
}

function sendNotification(title, message, meta = null) {
  if (!chrome.notifications?.create) return;
  const id = createId('notif');
  if (meta) {
    saveNotificationMeta(id, meta).catch(() => {});
  }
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
    consumeNotificationMeta(notifId)
      .then((meta) => {
        if (!meta) return;
        if (meta.filePath) {
          openNativePath(meta.filePath, true);
        } else if (meta.downloadId) {
          chrome.downloads.show(meta.downloadId);
        }
      })
      .catch(() => {});
  });
}

// ----- Save Processed Blob & Direct Download Poller -----

async function saveProcessedBlob(jobId, { blobUrl, filename, sizeBytes, expectedSize = null, stagedHandoff = false, restartReason = '', fallbackWarning = '' }) {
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
      expectedSize: expectedSize ?? sizeBytes ?? 0,
      stagedHandoff: Boolean(stagedHandoff),
      restartReason: restartReason || '',
      ...(fallbackWarning ? { fallbackWarning } : {}),
      progress: 99,
      state: 'handoff',
      status: 'downloading'
    });
    return { ok: true, downloadId };
  } catch (err) {
    const reason = err?.message || 'Failed to save file';
    await updateJob(jobId, {
      status: 'error',
      state: 'failed',
      errorCode: 'handoff_failed',
      error: reason
    });
    if (stagedHandoff) {
      sendToEngineHost({ action: 'HANDOFF_FAILED', jobId, reason }).catch(() => {});
    } else {
      revokeWorkerBlob(jobId);
    }
    await clearHeaderRules(jobId);
    return { ok: false, error: reason };
  }
}

function ensureDirectDownloadPoller() {
  if (directPollTimer) return;
  directPollTimer = setInterval(async () => {
    const queue = await listJobs();
    const activeDirect = queue.filter(
      (j) => j.engine === 'browser' && j.downloadId != null && j.status === 'downloading' && j.progress < 99
    );
    if (activeDirect.length === 0) {
      clearInterval(directPollTimer);
      directPollTimer = null;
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

        let speedBps = job.speedBps || 0;
        if (job.lastSampleAt && now > job.lastSampleAt && recv >= (job.lastSampleBytes || 0)) {
          speedBps = Math.round(((recv - (job.lastSampleBytes || 0)) * 1000) / (now - job.lastSampleAt));
        }

        const eta = speedBps > 0 && tot > recv ? Math.round((tot - recv) / speedBps) : 0;
        await updateJob(job.id, {
          progress: pct,
          downloadedBytes: recv,
          totalBytes: tot,
          speedBps,
          eta,
          lastSampleBytes: recv,
          lastSampleAt: now
        });
      } catch {
        // ignore transient search errors
      }
    }
  }, 500);
}

// ----- Companion Job Callbacks (Active Only When settings.companion_enabled === true) -----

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
  const settings = await getSettings();
  if (!settings.companion_enabled) return;

  const remoteJobs = await fetchNativeJobs();
  if (!remoteJobs) return;

  for (const [jid, rj] of Object.entries(remoteJobs)) {
    const existing = await getJob(jid);
    if (!existing) {
      if (rj.status === 'completed') continue;
      await putJob({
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
    } else if (existing.engine === 'native' && (existing.status !== rj.status || existing.progress !== rj.progress)) {
      await updateJob(jid, {
        status: rj.status || existing.status,
        progress: rj.progress ?? existing.progress,
        speedBps: rj.speedBps ?? 0,
        eta: rj.eta ?? 0,
        downloadedBytes: rj.downloadedBytes ?? existing.downloadedBytes,
        totalBytes: rj.totalBytes || existing.totalBytes,
        filePath: rj.filePath || existing.filePath,
        error: rj.error || ''
      });
    }

    if (rj.status === 'downloading' || rj.status === 'muxing' || rj.status === 'waiting') {
      attachNativeJobCallbacks(jid, createNativeJobCallbacks(jid, rj.filename || 'video.mp4', rj.totalBytes || 0));
    }
  }
}

// ----- Unified Download Dispatcher (Browser Engine Primary; Optional Companion Behind Flag) -----

async function startDownloadJob({ media, format }) {
  const settings = await getSettings();
  const companionEnabled = Boolean(settings.companion_enabled);
  const nativeStatus = companionEnabled
    ? await pingNativeHost(false)
    : { connected: false, disabled: true };

  const jobId = createId('job');
  const filename = sanitizeFilename(media.title, format.label, format.ext || 'mp4');

  const isNativeFormat =
    format.protocol === 'native' ||
    format.protocol === 'native_mp3' ||
    format.protocol === 'native_audio';

  const shouldUseNative =
    companionEnabled &&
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

  await putJob(job);
  await syncGlobalDownloadBadge(await listJobs());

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

  if (isNativeFormat && (!companionEnabled || !nativeStatus.connected)) {
    const errMsg = companionEnabled
      ? 'Companion offline — cannot download native-only format'
      : 'Companion disabled (enable companion_enabled in settings for native-only format)';
    await updateJob(jobId, { status: 'error', error: errMsg });
    return { success: false, error: errMsg };
  }

  return await runBrowserDownloadJob(jobId, browserCtx);
}

async function runBrowserDownloadJob(jobId, { media, format, filename, settings }) {
  const targetUrls = [format.url, format.audioUrl, media.sourceUrl].filter(Boolean);
  await registerHeaderRules(jobId, targetUrls, media.headers || {});

  // All browser-mode downloads (direct Range chunks, HLS, split, MP3) run inside the dedicated Engine Worker
  try {
    await sendToEngineHost(
      {
        action: 'START_ENGINE_JOB',
        jobId,
        filename,
        title: media.title || filename,
        host: media.host || '',
        pageUrl: media.sourceUrl || '',
        format,
        headers: media.headers || {},
        threads: settings.threads || 4,
        speedLimitBps: settings.speedLimitBps || 0
      },
      {
        ensureAlive: true,
        onRespawn: () => runRecoveryPass('host_respawn')
      }
    );
    return { success: true, jobId, engine: 'browser' };
  } catch (err) {
    await clearHeaderRules(jobId);
    await updateJob(jobId, {
      status: 'error',
      state: 'failed',
      errorCode: 'handoff_failed',
      error: err?.message || 'Engine host failed to start'
    });
    return { success: false, error: err?.message };
  }
}

async function startThumbnailDownload(title, thumb, headers = {}) {
  if (!thumb?.url) return { success: false, error: 'Missing thumbnail URL' };
  const ext = thumb.ext || 'jpg';
  const filename = sanitizeFilename(title || 'video', thumb.label || 'thumbnail', ext);
  let targetUrl = thumb.url;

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
  sendToEngineHost({ action: 'REVOKE_BLOB_URL', jobId }).catch(() => {});
}

chrome.downloads.onChanged.addListener(async (delta) => {
  const job = await findJobByDownloadId(delta.id);
  if (!job) return;

  if (delta.state?.current === 'complete') {
    const [dlItem] = await chrome.downloads.search({ id: delta.id });
    const expectedSize = job.expectedSize || job.totalBytes || 0;
    const actualSize = dlItem?.fileSize > 0 ? dlItem.fileSize : (job.totalBytes || job.downloadedBytes || 0);
    const existsOk = dlItem ? dlItem.exists !== false : true;
    const sizeOk = !job.stagedHandoff || !expectedSize || actualSize === expectedSize;

    if (!existsOk || !sizeOk) {
      const reason = !existsOk
        ? 'Final file missing after browser handoff (staged data preserved)'
        : `Final file size mismatch (${actualSize} vs ${expectedSize} bytes; staged data preserved)`;
      await updateJob(job.id, {
        status: 'error',
        state: 'failed',
        errorCode: !existsOk ? 'final_file_missing' : 'handoff_failed',
        speedBps: 0,
        eta: 0,
        error: reason
      });
      if (job.stagedHandoff) {
        sendToEngineHost({ action: 'HANDOFF_FAILED', jobId: job.id, reason }).catch(() => {});
      } else {
        revokeWorkerBlob(job.id);
      }
      await clearHeaderRules(job.id);
      flashBadge('!', '#DC2626');
      return;
    }

    const completed = await updateJob(job.id, {
      status: 'completed',
      state: 'done',
      progress: 100,
      speedBps: 0,
      eta: 0,
      totalBytes: actualSize
    });
    await clearHeaderRules(job.id);
    if (job.stagedHandoff) {
      sendToEngineHost({ action: 'CONFIRM_HANDOFF_COMPLETE', jobId: job.id, finalSizeBytes: actualSize }).catch(() => {});
    } else {
      revokeWorkerBlob(job.id);
    }
    if (completed) {
      await addHistoryEntry(completed);
      flashBadge('✓', '#16A34A');
      const sz = formatBytes(actualSize);
      sendNotification('Download complete', `${completed.filename}${sz ? ` (${sz})` : ''}`, { downloadId: delta.id });
    }
  } else if (delta.state?.current === 'interrupted') {
    const err = delta.error?.current || 'Download interrupted';
    await updateJob(job.id, {
      status: 'error',
      state: 'failed',
      errorCode: 'handoff_failed',
      speedBps: 0,
      eta: 0,
      error: err
    });
    await clearHeaderRules(job.id);
    flashBadge('!', '#DC2626');
    sendNotification('Download failed', `${job.filename}: ${err}`);
    if (job.stagedHandoff) {
      sendToEngineHost({ action: 'HANDOFF_FAILED', jobId: job.id, reason: err }).catch(() => {});
    } else {
      revokeWorkerBlob(job.id);
    }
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
  if (settings.companion_enabled) {
    const nativeMedia = await extractViaNative(
      url || `https://www.youtube.com/watch?v=${videoId}`,
      {},
      settings.proxyUrl || ''
    );
    if (nativeMedia) {
      await upsertTabMedia(tabId, { ...nativeMedia, host: 'youtube.com' });
      return nativeMedia;
    }
  }
  const fallback = await fetchFullYoutubeMedia(videoId, pageResponse, playerJsUrl);
  if (fallback) {
    await upsertTabMedia(tabId, fallback);
  }
  return fallback;
}

async function triggerUniversalNativeExtract(tabId, pageUrl, force = false) {
  if (tabId == null || !pageUrl || !pageUrl.startsWith('http')) return;
  const settings = await getSettings();
  if (!settings.companion_enabled) return;
  if (extractYoutubeVideoId(pageUrl)) return;

  const key = tabExtractedKey(tabId);
  if (!force) {
    const prev = await chrome.storage.session.get(key);
    if (prev[key] === pageUrl) return;
  }
  await chrome.storage.session.set({ [key]: pageUrl });

  const status = await pingNativeHost(false);
  if (!status?.connected) return;

  const nativeMedia = await extractViaNative(pageUrl, { referer: pageUrl }, settings.proxyUrl || '').catch(() => null);
  if (nativeMedia && nativeMedia.formats?.length > 0) {
    await upsertTabMedia(tabId, nativeMedia);
  }
}

// ----- Runtime Message Router -----

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen' || msg.target === 'manager_worker' || msg.target === 'engine_host') {
    return false;
  }

  (async () => {
    switch (msg.action) {
      case 'HOST_HEARTBEAT': {
        await recordHostHeartbeat(msg);
        sendResponse({ ok: true });
        return;
      }

      case 'STORAGE_SELF_TEST': {
        const res = await sendToEngineHost(
          { action: 'STORAGE_SELF_TEST', phase: msg.phase, jobId: msg.jobId },
          { ensureAlive: true }
        );
        sendResponse(res);
        return;
      }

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
        const queue = await listJobs();
        const activeJobs = queue.filter((j) => j.status === 'downloading' || j.status === 'muxing' || j.status === 'paused');
        sendResponse({ media, activeJobs });
        return;
      }

      case 'GET_TAB_STATE': {
        const tabId = msg.tabId;
        const settings = await getSettings();
        if (settings.companion_enabled) {
          await syncPersistedNativeJobs().catch(() => {});
        }
        const [media, queue, history, nativeStatus] = await Promise.all([
          getTabMedia(tabId),
          listJobs(),
          getHistory(),
          settings.companion_enabled ? pingNativeHost(false) : Promise.resolve({ connected: false, disabled: true })
        ]);
        sendResponse({ media, queue, history, settings, nativeStatus });
        return;
      }

      case 'PING_NATIVE': {
        const settings = await getSettings();
        if (!settings.companion_enabled) {
          sendResponse({ ok: true, nativeStatus: { connected: false, disabled: true } });
          return;
        }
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
        const job = await getJob(msg.jobId);
        if (job) {
          if (job.engine === 'native') {
            await pauseNativeDownload(job.id);
          } else {
            sendToEngineHost({ action: 'PAUSE_ENGINE_JOB', jobId: job.id }).catch(() => {});
          }
          await updateJob(job.id, { status: 'paused', state: 'paused', speedBps: 0, eta: 0, error: '' });
        }
        sendResponse({ ok: true });
        return;
      }

      case 'RESUME_JOB': {
        const job = await getJob(msg.jobId);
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
              await updateJob(job.id, { status: 'downloading', state: 'downloading', error: '' });
            } else {
              await updateJob(job.id, { status: 'error', state: 'failed', error: 'Companion offline — cannot resume' });
            }
          } else {
            const settings = await getSettings();
            const targetUrls = [job.format?.url, job.format?.audioUrl, job.sourceUrl].filter(Boolean);
            await registerHeaderRules(job.id, targetUrls, job.headers || {});
            await updateJob(job.id, { status: 'downloading', state: 'downloading', error: '' });
            await sendToEngineHost(
              {
                action: 'RESUME_ENGINE_JOB',
                jobId: job.id,
                newUrl: msg.newUrl || undefined,
                threads: settings.threads || 4
              },
              {
                ensureAlive: true,
                onRespawn: () => runRecoveryPass('host_respawn')
              }
            ).catch((err) => {
              updateJob(job.id, { status: 'error', state: 'failed', error: err?.message || 'Resume failed' }).catch(() => {});
            });
          }
        }
        sendResponse({ ok: true });
        return;
      }

      case 'SET_SPEED_LIMIT': {
        await sendToEngineHost({
          action: 'SET_SPEED_LIMIT',
          jobId: msg.jobId || '',
          bytesPerSec: Number(msg.bytesPerSec) || 0
        }).catch(() => {});
        sendResponse({ ok: true });
        return;
      }

      case 'CANCEL_JOB': {
        const job = await getJob(msg.jobId);
        if (job) {
          if (job.engine === 'native') {
            cancelNativeDownload(job.id);
          } else {
            if (job.downloadId) await chrome.downloads.cancel(job.downloadId).catch(() => {});
            sendToEngineHost({ action: 'CANCEL_ENGINE_JOB', jobId: job.id }).catch(() => {});
            await clearHeaderRules(job.id);
          }
          await deleteJob(job.id);
          await syncGlobalDownloadBadge(await listJobs());
        }
        sendResponse({ ok: true });
        return;
      }

      case 'RETRY_JOB': {
        const job = await getJob(msg.jobId);
        if (job && job.engine === 'native') {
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
          await deleteJob(job.id);
          const res = await startDownloadJob({ media: job.media, format: job.format });
          sendResponse(res);
          return;
        }
        sendResponse({ success: false });
        return;
      }

      case 'CLEAR_COMPLETED_QUEUE': {
        const removed = await clearFinishedJobs();
        for (const j of removed) {
          if (j.engine === 'native') cancelNativeDownload(j.id);
        }
        await syncGlobalDownloadBadge(await listJobs());
        sendResponse({ ok: true });
        return;
      }

      case 'CLEAR_HISTORY': {
        await clearHistory();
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
        const next = await saveSettings(msg.patch || {});
        sendResponse({ ok: true, settings: next });
        return;
      }

      case 'OFFSCREEN_PROGRESS': {
        await updateJob(msg.jobId, {
          status: msg.status || 'downloading',
          ...(msg.state ? { state: msg.state } : {}),
          ...(msg.resumable !== undefined ? { resumable: Boolean(msg.resumable) } : {}),
          ...(msg.errorCode !== undefined ? { errorCode: msg.errorCode } : {}),
          ...(msg.error !== undefined ? { error: msg.error } : {}),
          ...(msg.restartReason ? { restartReason: msg.restartReason } : {}),
          progress: msg.progress ?? 0,
          speedBps: msg.speedBps ?? 0,
          eta: msg.eta ?? 0,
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
          sizeBytes: msg.sizeBytes,
          expectedSize: msg.expectedSize,
          stagedHandoff: msg.stagedHandoff,
          restartReason: msg.restartReason,
          fallbackWarning: msg.fallbackWarning
        });
        sendResponse(res);
        return;
      }

      case 'OFFSCREEN_ERROR': {
        await updateJob(msg.jobId, {
          status: 'error',
          state: msg.state || 'failed',
          errorCode: msg.errorCode || '',
          speedBps: 0,
          eta: 0,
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
