// Dloader — Background Coordinator (Crash-Safe Storage, Engine Host Supervisor, Live Badge, Notifications)

import { STORAGE_KEYS } from '../shared/constants.js';
import {
  authorizeRuntimeMessage,
  sanitizeHttpUrl,
  sanitizePlatformMediaPayload
} from '../shared/message-guard.js';
import {
  DEFAULT_SETTINGS,
  buildThumbnailOptions,
  createId,
  formatBytes,
  sanitizeCustomFilename,
  sanitizeFilename
} from '../shared/schema.js';
import {
  buildSourceDescriptor,
  jobFieldsFromDescriptor,
  sanitizeHeadersForPersistence
} from '../shared/source-descriptor.js';
import { accumulatePersistedSample, PERSIST_RING_CAPACITY } from '../shared/speed-samples.js';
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
import { stateToLegacyStatus } from '../engine/state-machine.js';
import { clearAllSessionRules, clearHeaderRules, ensureFirefoxHeaderInjector, registerHeaderRules } from './dnr.js';
import {
  closeAllManagerTabs,
  ensureEngineHost,
  ensureManagerTab,
  getHostHeartbeatState,
  isHeartbeatFresh,
  recordHostHeartbeat,
  sendToEngineHost,
  startHostWatchdog
} from './host-manager.js';
import {
  dismissRecoveryBanner,
  getRecoveryBanner,
  runRecoveryPass as runRecoveryPassCore,
  saveRecoveryBanner
} from './recovery.js';
import {
  countActiveBrowserJobs,
  normalizePriority,
  selectJobsToDemote,
  selectJobsToStart
} from './queue-scheduler.js';
import {
  clearTabMedia,
  getTabMedia,
  initSniffer,
  setTabMeta,
  tabExtractedKey,
  upsertTabMedia
} from './sniffer.js';
import { refreshJobUrl } from './url-refresh.js';
import { buildYoutubeMediaFromResponses, extractYoutubeVideoId, fetchFullYoutubeMedia } from './youtube.js';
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
/** @type {Set<string>} */
const refreshInFlight = new Set();
/** @type {Set<string>} */
const startingJobIds = new Set();
/** @type {Map<string, { lastPersistAt: number, sumBps: number, count: number }>} */
const speedPersistAcc = new Map();

initSniffer();
ensureFirefoxHeaderInjector();

// ----- Lifecycle Hooks (Startup, Install, Host Respawn Recovery) -----

async function hasActiveWorkerJobs() {
  const jobs = await listJobs();
  return jobs.some(
    (j) =>
      j.engine === 'browser' &&
      (j.status === 'downloading' ||
        j.status === 'muxing' ||
        j.status === 'waiting' ||
        j.status === 'waiting_network' ||
        j.status === 'needs_refresh')
  );
}

/**
 * Recovery pass invoked on browser startup, extension install/update, and engine host respawn.
 * Serialized via `recoveryInFlight` so concurrent startup/installed/host_respawn triggers never
 * race and double-resume the same job (e.g. Firefox temp-addon install + manager tab startup).
 */
let recoveryInFlight = null;

async function runRecoveryPass(reason = 'startup') {
  if (recoveryInFlight) return await recoveryInFlight;
  recoveryInFlight = _runRecoveryPassImpl(reason).finally(() => {
    recoveryInFlight = null;
  });
  return await recoveryInFlight;
}

async function _runRecoveryPassImpl(reason = 'startup') {
  const result = await runRecoveryPassCore(reason, {
    listJobs,
    updateJob,
    getHostHeartbeatState,
    isHeartbeatFresh,
    async verifyTailJob(jobId) {
      try {
        return await sendToEngineHost(
          { action: 'VERIFY_TAIL_JOB', jobId, tailCount: 4 },
          { ensureAlive: reason !== 'host_respawn' }
        );
      } catch {
        return null;
      }
    },
    excludeJobIds: startingJobIds,
    async lookupDownload(downloadId) {
      const [dl] = await chrome.downloads.search({ id: downloadId });
      if (!dl) return null;
      return {
        exists: dl.exists !== false,
        complete: dl.state === 'complete',
        fileSize: dl.fileSize || 0
      };
    },
    clearHeaderRules,
    addHistoryEntry,
    saveBanner: saveRecoveryBanner,
    getSettings,
    async autoResumeJob(jobId) {
      await resumeBrowserJob(jobId, { forceRefresh: false });
    }
  });

  // Confirm handoff for jobs reconciled as complete during recovery
  for (const job of await listJobs()) {
    if (job.status === 'completed' && job.stagedHandoff && job.downloadId != null) {
      sendToEngineHost(
        { action: 'CONFIRM_HANDOFF_COMPLETE', jobId: job.id, finalSizeBytes: job.totalBytes || 0 },
        { ensureAlive: true }
      ).catch(() => {});
    }
  }

  const updatedJobs = await listJobs();
  await syncGlobalDownloadBadge(updatedJobs);

  if (result.hasUnfinishedWorkerJobs && reason !== 'host_respawn') {
    await ensureEngineHost().catch(() => {});
  }
  await drainQueue().catch(() => {});

  if (result.recoveredCount > 0) {
    flashBadge('↻', '#F0B020');
    sendNotification(
      'Downloads recovered',
      `${result.recoveredCount} download${result.recoveredCount === 1 ? '' : 's'} ready to resume`
    );
  }
}

async function handleBootstrap(reason) {
  const existing = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  if (!existing[STORAGE_KEYS.SETTINGS]) {
    await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: DEFAULT_SETTINGS });
  } else if ((existing[STORAGE_KEYS.SETTINGS].uiDefaultsVersion || 0) < (DEFAULT_SETTINGS.uiDefaultsVersion || 2)) {
    await chrome.storage.local.set({
      [STORAGE_KEYS.SETTINGS]: {
        ...DEFAULT_SETTINGS,
        ...existing[STORAGE_KEYS.SETTINGS],
        inlineButton: false,
        uiDefaultsVersion: DEFAULT_SETTINGS.uiDefaultsVersion
      }
    });
  }
  await clearAllSessionRules();

  // Firefox temporary-addon reloads leave stale Manager tabs holding the Web Lock.
  const isFirefox = typeof __IS_FIREFOX__ !== 'undefined'
    ? __IS_FIREFOX__
    : typeof chrome.offscreen === 'undefined';
  if (isFirefox && (reason === 'installed' || reason === 'startup')) {
    await closeAllManagerTabs().catch(() => {});
  }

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

/** Fail browser jobs that never leave Starting (0 bytes) so the UI cannot hang forever. */
const STUCK_START_MS = 60_000;
setInterval(() => {
  listJobs()
    .then(async (jobs) => {
      const now = Date.now();
      for (const job of jobs) {
        if (job.engine !== 'browser') continue;
        if (job.status !== 'downloading') continue;
        if ((job.progress || 0) > 0 || (job.downloadedBytes || 0) > 0) continue;
        if ((job.segmentsDone || 0) > 0) continue;
        const anchor = job.lastActivityAt || job.createdAt || 0;
        if (!anchor || now - anchor < STUCK_START_MS) continue;
        await updateJob(job.id, {
          status: 'error',
          state: 'failed',
          errorCode: 'stalled',
          error:
            'Download engine never started. Keep the Manager tab open, Cancel, then retry. If Manager shows "engine error", reload the temporary add-on.',
          speedBps: 0,
          eta: 0
        });
        sendToEngineHost({ action: 'CANCEL_ENGINE_JOB', jobId: job.id }).catch(() => {});
        clearHeaderRules(job.id).catch(() => {});
      }
    })
    .catch(() => {});
}, 15_000);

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
    const needsRefresh = queue.filter((j) => j.status === 'needs_refresh' || j.state === 'needs_refresh');
    const recoveredPaused = queue.filter((j) => j.status === 'paused' && j.recovered);
    if (active.length > 0) {
      const avg = Math.round(active.reduce((sum, j) => sum + (j.progress || 0), 0) / active.length);
      await chrome.action.setBadgeBackgroundColor({ color: '#0FA3B1' });
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({ color: '#FFFFFF' });
      }
      await chrome.action.setBadgeText({ text: `${Math.min(99, Math.max(1, avg))}%` });
    } else if (needsRefresh.length > 0) {
      await chrome.action.setBadgeBackgroundColor({ color: '#DC2626' });
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({ color: '#FFFFFF' });
      }
      await chrome.action.setBadgeText({ text: '!' });
    } else if (waiting.length > 0 || recoveredPaused.length > 0) {
      await chrome.action.setBadgeBackgroundColor({ color: '#F0B020' });
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({ color: '#0B1F3A' });
      }
      await chrome.action.setBadgeText({ text: recoveredPaused.length > 0 && waiting.length === 0 ? '↻' : '…' });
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
    // Always honor any rename performed before saving
    const latestJob = await getJob(jobId);
    const finalFilename = latestJob?.filename || filename;
    const downloadId = await chrome.downloads.download({
      url: blobUrl,
      filename: finalFilename,
      saveAs: false,
      conflictAction: 'uniquify'
    });
    await updateJob(jobId, {
      downloadId,
      filename: finalFilename,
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

/**
 * Detect whether the active window is incognito (ephemeral storage — downloads not reliably resumable).
 * @returns {Promise<boolean>}
 */
async function detectIncognitoContext() {
  try {
    if (chrome.extension?.inIncognitoContext) return true;
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return Boolean(tab?.incognito);
  } catch {
    return false;
  }
}

// ----- Queue Parallel-Limit & Priority Scheduler -----

let drainInFlight = null;

async function drainQueue() {
  if (drainInFlight) return await drainInFlight;
  drainInFlight = _drainQueueImpl().finally(() => {
    drainInFlight = null;
  });
  return await drainInFlight;
}

async function _drainQueueImpl() {
  const settings = await getSettings();
  const maxParallel = Math.max(1, Math.min(10, Math.round(Number(settings.maxParallelDownloads) || DEFAULT_SETTINGS.maxParallelDownloads)));
  let jobs = await listJobs();

  // 1. If user lowered maxParallelDownloads below active count, demote lowest-priority active downloads back to queued
  const toDemote = selectJobsToDemote(jobs, maxParallel);
  for (const j of toDemote) {
    if (startingJobIds.has(j.id)) continue;
    await sendToEngineHost({ action: 'PAUSE_ENGINE_JOB', jobId: j.id }).catch(() => {});
    await updateJob(j.id, {
      status: 'queued',
      state: 'queued',
      speedBps: 0,
      eta: 0,
      userPaused: false,
      recovered: false,
      error: 'Queued — waiting for parallel slot'
    });
  }

  // 2. Fill available parallel slots with highest-priority queued jobs
  jobs = await listJobs();
  const toStart = selectJobsToStart(jobs, maxParallel);
  for (const j of toStart) {
    if (startingJobIds.has(j.id)) continue;
    if ((j.downloadedBytes || 0) > 0 || (j.segmentsDone || 0) > 0 || j.hasStartedEngine) {
      await resumeBrowserJob(j.id, { forceRefresh: false }).catch(() => {});
    } else if (j.media && j.format) {
      await updateJob(j.id, {
        status: 'downloading',
        state: 'downloading',
        userPaused: false,
        error: '',
        hasStartedEngine: true,
        lastActivityAt: Date.now()
      });
      await runBrowserDownloadJob(j.id, {
        media: j.media,
        format: j.format,
        filename: j.filename,
        settings,
        connections: j.connections || settings.threads || 4,
        speedLimitBps: j.speedLimitBps || 0
      }).catch(() => {});
    }
  }
  await syncGlobalDownloadBadge(await listJobs());
}

async function startDownloadJob({
  media,
  format,
  tabId = null,
  priority = 'normal',
  customFilename = '',
  speedLimitBps = 0,
  connections = 0
}) {
  if (media?.isDrm || format?.isDrm) {
    return {
      success: false,
      errorCode: 'drm_protected',
      error: `DRM-protected stream (${media?.drmReason || 'EME/DRM'}) — Dloader does not bypass DRM.`
    };
  }
  const settings = await getSettings();
  const companionEnabled = Boolean(settings.companion_enabled);
  const nativeStatus = companionEnabled
    ? await pingNativeHost(false)
    : { connected: false, disabled: true };

  const jobId = createId('job');
  const filename = customFilename
    ? sanitizeCustomFilename(customFilename, format.ext || 'mp4')
    : sanitizeFilename(media.title, format.label, format.ext || 'mp4');
  const incognito = await detectIncognitoContext();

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

  const sourceDescriptor = buildSourceDescriptor({
    media,
    format,
    pageUrl: media.sourceUrl || media.pageUrl || '',
    tabId
  });
  const descFields = jobFieldsFromDescriptor(sourceDescriptor);

  const existingJobs = await listJobs();
  const maxParallel = Math.max(1, Math.min(10, Math.round(Number(settings.maxParallelDownloads) || DEFAULT_SETTINGS.maxParallelDownloads)));
  const shouldQueue = !shouldUseNative && !isNativeFormat && countActiveBrowserJobs(existingJobs) >= maxParallel;
  const maxOrder = existingJobs.reduce((m, j) => Math.max(m, Number(j.queueOrder) || 0), 0);
  const jobConnections = Math.max(1, Math.min(16, Number(connections) || Number(settings.threads) || 4));
  const jobSpeedLimit = Math.max(0, Number(speedLimitBps) || 0);

  const job = {
    id: jobId,
    title: media.title || 'Video',
    filename,
    thumbnail: media.thumbnail || '',
    quality: format.label || '',
    ext: format.ext || 'mp4',
    host: media.host || '',
    sourceUrl: descFields.sourceUrl || format.url || media.sourceUrl,
    protocol: format.protocol || 'direct',
    engine: shouldUseNative ? 'native' : 'browser',
    priority: normalizePriority(priority),
    queueOrder: maxOrder + 1,
    connections: jobConnections,
    speedLimitBps: jobSpeedLimit,
    hasStartedEngine: !shouldQueue,
    status: shouldQueue ? 'queued' : 'downloading',
    state: shouldQueue ? 'queued' : 'downloading',
    userPaused: false,
    progress: 0,
    speedBps: 0,
    eta: 0,
    downloadedBytes: 0,
    totalBytes: format.sizeBytes || format.estimatedBytes || 0,
    segmentsDone: 0,
    segmentsTotal: 0,
    downloadId: null,
    filePath: '',
    error: shouldQueue
      ? 'Queued — waiting for parallel slot'
      : (incognito
          ? 'Incognito: this download is not resumable after the window closes (ephemeral storage)'
          : ''),
    headers: descFields.headers,
    format,
    media,
    sourceDescriptor: descFields.sourceDescriptor,
    incognito,
    lastActivityAt: Date.now(),
    createdAt: Date.now()
  };

  await putJob(job);
  await syncGlobalDownloadBadge(await listJobs());

  if (shouldQueue) {
    return { success: true, jobId, engine: 'browser', queued: true, incognito };
  }

  const browserCtx = { media, format, filename, settings, connections: jobConnections, speedLimitBps: jobSpeedLimit };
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
        headers: descFields.headers,
        proxy: settings.proxyUrl || '',
        threads: settings.threads || 8
      },
      createNativeJobCallbacks(jobId, filename, job.totalBytes, browserCtx)
    );
    if (started) return { success: true, jobId, engine: 'native', incognito };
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

async function runBrowserDownloadJob(jobId, { media, format, filename, settings, connections = 0, speedLimitBps = 0 }) {
  const headers = sanitizeHeadersForPersistence(media.headers || {});
  // Only media CDN URLs — never the watch page host (would break YouTube Innertube detection).
  const targetUrls = [format.url, format.audioUrl].filter(Boolean);
  // DNR session rules do not survive browser restart — always (re)register at start/resume
  await clearHeaderRules(jobId);
  await registerHeaderRules(jobId, targetUrls, headers);

  // Visible before engine ack so Queue/Manager never look frozen on silent "Starting…"
  await updateJob(jobId, {
    error: 'Connecting to download engine…',
    hasStartedEngine: true,
    lastActivityAt: Date.now()
  });

  startingJobIds.add(jobId);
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
        headers,
        threads: connections || settings.threads || 4,
        speedLimitBps: Math.max(0, Number(speedLimitBps) || 0),
        globalSpeedLimitBps: Math.max(0, Number(settings.speedLimitBps) || 0)
      },
      {
        ensureAlive: true,
        onRespawn: () => runRecoveryPass('host_respawn')
      }
    );
    await updateJob(jobId, {
      error: 'Engine accepted job — probing media…',
      lastActivityAt: Date.now()
    });
    return { success: true, jobId, engine: 'browser' };
  } catch (err) {
    await clearHeaderRules(jobId);
    await updateJob(jobId, {
      status: 'error',
      state: 'failed',
      errorCode: 'handoff_failed',
      error: err?.message || 'Engine host failed to start'
    });
    drainQueue().catch(() => {});
    return { success: false, error: err?.message };
  } finally {
    startingJobIds.delete(jobId);
  }
}

/**
 * Refresh expired URL (if needed) and resume a browser-engine job. Always re-registers DNR rules.
 * @param {string} jobId
 * @param {{ forceRefresh?: boolean, acceptRestart?: boolean }} [opts]
 */
async function resumeBrowserJob(jobId, opts = {}) {
  const job = await getJob(jobId);
  if (!job || job.engine === 'native') return { ok: false, error: 'Job not found or native' };
  if (job.status === 'completed' || job.state === 'done') return { ok: true, jobId, alreadyDone: true };
  if (startingJobIds.has(jobId)) return { ok: true, jobId, alreadyStarting: true };

  const settings = await getSettings();
  const needsRefresh =
    opts.forceRefresh ||
    job.status === 'needs_refresh' ||
    job.state === 'needs_refresh' ||
    job.errorCode === 'url_expired';

  let newUrl = job.format?.url || job.sourceDescriptor?.url || '';
  let newAudioUrl = job.format?.audioUrl || job.sourceDescriptor?.audioUrl || '';
  let headers = sanitizeHeadersForPersistence(job.headers || job.sourceDescriptor?.headers || {});
  let format = job.format;
  let refreshPlan = false;

  if (needsRefresh) {
    if (refreshInFlight.has(jobId)) return { ok: false, error: 'Refresh already in progress' };
    refreshInFlight.add(jobId);
    try {
      const refreshed = await refreshJobUrl(job, {
        previousValidators: job.validators || null,
        getTabMedia: async (tabId) => getTabMedia(tabId),
        fetchYoutube: async (videoId) => {
          const preferredTab = job.sourceDescriptor?.params?.tabId ?? null;
          const viaTab = await extractYoutubeViaTabScript(videoId, preferredTab);
          if (viaTab?.formats?.length) return viaTab;
          return await fetchFullYoutubeMedia(videoId);
        }
      });
      if (!refreshed.ok) {
        await updateJob(jobId, {
          status: 'needs_refresh',
          state: 'needs_refresh',
          errorCode: refreshed.errorCode || 'extractor_failed',
          error: refreshed.errorMessage || 'URL refresh failed',
          speedBps: 0,
          eta: 0
        });
        return { ok: false, error: refreshed.errorMessage, errorCode: refreshed.errorCode };
      }
      if (refreshed.restartRequired && !opts.acceptRestart) {
        await updateJob(jobId, {
          status: 'needs_refresh',
          state: 'needs_refresh',
          errorCode: 'validator_changed',
          error: refreshed.errorMessage || 'Server file changed — restart required (not silent)',
          restartRequired: true,
          restartReason: refreshed.errorMessage || 'validator_changed',
          sourceDescriptor: refreshed.descriptor,
          format: refreshed.format || job.format,
          headers: refreshed.headers || headers,
          validators: refreshed.validators,
          speedBps: 0,
          eta: 0
        });
        return {
          ok: false,
          restartRequired: true,
          error: refreshed.errorMessage,
          errorCode: 'validator_changed'
        };
      }
      newUrl = refreshed.newUrl || newUrl;
      newAudioUrl = refreshed.newAudioUrl || newAudioUrl;
      headers = refreshed.headers || headers;
      format = refreshed.format
        ? { ...job.format, ...refreshed.format, url: newUrl, audioUrl: newAudioUrl || null }
        : { ...job.format, url: newUrl, audioUrl: newAudioUrl || null };
      refreshPlan = true;
      await updateJob(jobId, {
        sourceDescriptor: refreshed.descriptor,
        format,
        headers,
        validators: refreshed.validators,
        restartRequired: false,
        error: '',
        errorCode: ''
      });
    } finally {
      refreshInFlight.delete(jobId);
    }
  }

  const targetUrls = [newUrl, newAudioUrl].filter(Boolean);
  await clearHeaderRules(jobId);
  await registerHeaderRules(jobId, targetUrls, headers);

  await updateJob(jobId, {
    status: 'downloading',
    state: 'downloading',
    error: '',
    errorCode: '',
    recovered: false,
    userPaused: false,
    hasStartedEngine: true,
    lastActivityAt: Date.now()
  });

  startingJobIds.add(jobId);
  try {
    await sendToEngineHost(
      {
        action: 'RESUME_ENGINE_JOB',
        jobId,
        newUrl: newUrl || undefined,
        newAudioUrl: newAudioUrl || undefined,
        headers,
        refreshPlan,
        format,
        filename: job.filename,
        title: job.title || job.filename,
        host: job.host || '',
        pageUrl: job.media?.sourceUrl || job.sourceDescriptor?.pageUrl || '',
        threads: job.connections || settings.threads || 4,
        speedLimitBps: Math.max(0, Number(job.speedLimitBps) || 0),
        globalSpeedLimitBps: Math.max(0, Number(settings.speedLimitBps) || 0)
      },
      {
        ensureAlive: true,
        onRespawn: () => runRecoveryPass('host_respawn')
      }
    );
    return { ok: true, jobId };
  } catch (err) {
    await updateJob(jobId, {
      status: 'error',
      state: 'failed',
      error: err?.message || 'Resume failed'
    });
    return { ok: false, error: err?.message };
  } finally {
    startingJobIds.delete(jobId);
  }
}

/**
 * Auto-refresh once when the engine reports needs_refresh / url_expired.
 * @param {string} jobId
 */
async function autoRefreshOnExpiry(jobId) {
  if (refreshInFlight.has(jobId)) return;
  const result = await resumeBrowserJob(jobId, { forceRefresh: true });
  if (!result.ok && !result.restartRequired) {
    flashBadge('!', '#DC2626');
    sendNotification('URL expired', result.error || 'Could not refresh download URL');
  } else if (result.restartRequired) {
    flashBadge('!', '#DC2626');
    sendNotification('File changed', result.error || 'Server file changed — restart required');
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
      drainQueue().catch(() => {});
      return;
    }

    const completed = await updateJob(job.id, {
      status: 'completed',
      state: 'done',
      progress: 100,
      speedBps: 0,
      eta: 0,
      totalBytes: actualSize,
      completedAt: Date.now()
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
    drainQueue().catch(() => {});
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
    drainQueue().catch(() => {});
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

/**
 * Query YouTube Innertube directly inside an open youtube.com tab's MAIN world so requests carry
 * native `Origin: https://www.youtube.com` and `VISITOR_DATA` (avoiding Chrome SW Origin 403s
 * and working even on YouTube tabs opened before Dloader was loaded/reloaded).
 * @param {string} videoId
 * @param {number | null} [preferredTabId]
 */
async function extractYoutubeViaTabScript(videoId, preferredTabId = null) {
  if (!videoId || !chrome.scripting?.executeScript) return null;
  let targetTabId = null;
  try {
    if (preferredTabId != null) {
      const t = await chrome.tabs.get(preferredTabId).catch(() => null);
      if (t?.id != null && t.url && t.url.includes('youtube.com')) {
        targetTabId = t.id;
      }
    }
    if (targetTabId == null) {
      const ytTabs = await chrome.tabs.query({ url: ['*://*.youtube.com/*'] }).catch(() => []);
      const exact = ytTabs.find((t) => t.id != null && t.url && t.url.includes(videoId));
      const any = ytTabs.find((t) => t.id != null);
      targetTabId = exact?.id ?? any?.id ?? null;
    }
  } catch {
    return null;
  }
  if (targetTabId == null) return null;

  try {
    const execRes = await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      world: 'MAIN',
      args: [videoId],
      func: async (vid) => {
        const vd = (typeof window.ytcfg?.get === 'function' ? window.ytcfg.get('VISITOR_DATA') : '') || '';
        const playerJsUrl =
          (typeof window.ytcfg?.get === 'function' ? window.ytcfg.get('PLAYER_JS_URL') : '') ||
          document.querySelector('script[src*="/base.js"]')?.getAttribute('src') ||
          '';
        const clients = [
          {
            headers: {
              'Content-Type': 'application/json',
              'X-YouTube-Client-Name': '28',
              'X-YouTube-Client-Version': '1.65.10',
              ...(vd ? { 'X-Goog-Visitor-Id': vd } : {})
            },
            context: {
              client: {
                clientName: 'ANDROID_VR',
                clientVersion: '1.65.10',
                deviceMake: 'Oculus',
                deviceModel: 'Quest 3',
                osName: 'Android',
                osVersion: '12L',
                androidSdkVersion: 32,
                ...(vd ? { visitorData: vd } : {}),
                hl: 'en',
                gl: 'US'
              }
            }
          },
          {
            headers: {
              'Content-Type': 'application/json',
              'X-YouTube-Client-Name': '5',
              'X-YouTube-Client-Version': '20.10.4',
              ...(vd ? { 'X-Goog-Visitor-Id': vd } : {})
            },
            context: {
              client: {
                clientName: 'IOS',
                clientVersion: '20.10.4',
                deviceMake: 'Apple',
                deviceModel: 'iPhone16,2',
                osName: 'iPhone',
                osVersion: '18.3.2.22D82',
                ...(vd ? { visitorData: vd } : {}),
                hl: 'en',
                gl: 'US'
              }
            }
          }
        ];

        const run = async (credMode) => {
          const list = await Promise.all(
            clients.map(async (c) => {
              try {
                const r = await fetch('/youtubei/v1/player?prettyPrint=false', {
                  method: 'POST',
                  credentials: credMode,
                  headers: c.headers,
                  body: JSON.stringify({
                    context: c.context,
                    videoId: vid,
                    contentCheckOk: true,
                    racyCheckOk: true
                  })
                });
                if (!r.ok) return null;
                const j = await r.json();
                if (j?.playabilityStatus?.status !== 'OK' || !j?.streamingData) return null;
                return {
                  videoDetails: j.videoDetails || null,
                  streamingData: j.streamingData || null,
                  captions: j.captions || null
                };
              } catch {
                return null;
              }
            })
          );
          return list.filter(Boolean);
        };

        let responses = await run('omit');
        if (responses.length === 0) responses = await run('include');
        return { responses, playerJsUrl };
      }
    });

    const payload = execRes?.[0]?.result;
    if (payload?.responses?.length > 0) {
      return await buildYoutubeMediaFromResponses(videoId, payload.responses, payload.playerJsUrl || '');
    }
  } catch {
    // fall back to SW path
  }
  return null;
}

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
  if (!pageResponse) {
    const viaTab = await extractYoutubeViaTabScript(videoId, tabId);
    if (viaTab) {
      await upsertTabMedia(tabId, viaTab);
      return viaTab;
    }
  }
  const fallback = await fetchFullYoutubeMedia(videoId, pageResponse, playerJsUrl);
  if (fallback) {
    await upsertTabMedia(tabId, fallback);
    return fallback;
  }
  if (pageResponse) {
    const viaTab = await extractYoutubeViaTabScript(videoId, tabId);
    if (viaTab) {
      await upsertTabMedia(tabId, viaTab);
      return viaTab;
    }
  }
  return null;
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
    const extId = chrome.runtime.id;
    const extOrigin = chrome.runtime.getURL('');
    const curSettings = await getSettings().catch(() => ({ inlineButton: false }));
    const auth = authorizeRuntimeMessage(msg, sender, {
      extId,
      extOrigin,
      inlineButtonEnabled: Boolean(curSettings?.inlineButton)
    });
    if (!auth.allowed) {
      sendResponse({ ok: false, success: false, error: auth.reason || 'Forbidden' });
      return;
    }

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
          const pUrl = sanitizeHttpUrl(msg.pageUrl) || sender.tab.url;
          const ignoredAdUrls = Array.isArray(msg.ignoredAdUrls)
            ? msg.ignoredAdUrls.slice(0, 40).map((u) => sanitizeHttpUrl(u)).filter(Boolean)
            : [];
          await setTabMeta(sender.tab.id, {
            title: msg.title,
            thumbnail: msg.thumbnail,
            duration: msg.duration,
            isDrm: msg.isDrm,
            subtitles: msg.subtitles,
            ...(ignoredAdUrls.length > 0 ? { ignoredAdUrls } : {}),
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
          const sanitized = sanitizePlatformMediaPayload(msg.media, sender.tab.url || '');
          if (sanitized.ok && sanitized.media) {
            await upsertTabMedia(sender.tab.id, sanitized.media);
          }
        }
        sendResponse({ ok: true });
        return;
      }

      case 'REPORT_YOUTUBE_RAW': {
        if (sender.tab?.id != null && msg.videoId) {
          const tabYtVid = extractYoutubeVideoId(sender.tab.url || '');
          if (!tabYtVid || tabYtVid !== msg.videoId) {
            sendResponse({ ok: false, error: 'YouTube videoId mismatch' });
            return;
          }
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
          const safeUrl = sanitizeHttpUrl(sender.tab.url || msg.url || '');
          if (safeUrl) await setTabMeta(sender.tab.id, { pageUrl: safeUrl });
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
        const hasAuthYt = media.some((m) => m.dedupKey === `youtube_${ytVid}` || m.dedupKey?.startsWith('native_'));
        const needsYt = ytVid && (
          !hasAuthYt ||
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
        let media = await getTabMedia(tabId);
        try {
          const tab = tabId != null ? await chrome.tabs.get(tabId) : null;
          const ytVid = extractYoutubeVideoId(tab?.url || '');
          const hasAuthYt = media.some((m) => m.dedupKey === `youtube_${ytVid}` || m.dedupKey?.startsWith('native_'));
          const needsYt = Boolean(
            ytVid &&
              (!hasAuthYt ||
                (media[0]?.formats || []).filter((f) => f.hasVideo !== false).length <= 1)
          );
          if (needsYt && tabId != null) {
            await extractYoutubeBestForTab(tabId, tab?.url || '', ytVid);
            media = await getTabMedia(tabId);
          }
        } catch {
          // ignore tab access errors
        }
        const [queue, history, nativeStatus, recoveryBanner] = await Promise.all([
          listJobs(),
          getHistory(),
          settings.companion_enabled ? pingNativeHost(false) : Promise.resolve({ connected: false, disabled: true }),
          getRecoveryBanner()
        ]);
        const incognito = await detectIncognitoContext();
        sendResponse({ media, queue, history, settings, nativeStatus, recoveryBanner, incognito });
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
        if (!auth.isExtensionPage) {
          // Content script (when inlineButton is enabled): NEVER trust caller-supplied URLs or headers;
          // resolve strictly against the background's own verified tab media store.
          const tabId = sender.tab?.id;
          const tabMedia = tabId != null ? await getTabMedia(tabId) : [];
          const matchedMedia = tabMedia.find(
            (m) => (msg.media?.id && m.id === msg.media.id) || (msg.media?.dedupKey && m.dedupKey === msg.media.dedupKey)
          );
          const matchedFormat = matchedMedia?.formats?.find(
            (f) => (msg.format?.id && f.id === msg.format.id) || (msg.format?.url && f.url === msg.format.url && f.protocol === msg.format.protocol)
          );
          if (!matchedMedia || !matchedFormat) {
            sendResponse({ success: false, error: 'Forbidden: requested media not found in verified tab store' });
            return;
          }
          const res = await startDownloadJob({ media: matchedMedia, format: matchedFormat, tabId });
          sendResponse(res);
          return;
        }
        const res = await startDownloadJob({
          media: msg.media,
          format: msg.format,
          tabId: msg.tabId ?? sender.tab?.id ?? null
        });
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
        const res = await startDownloadJob({ media: first, format: first.formats[0], tabId });
        sendResponse(res);
        return;
      }

      case 'DOWNLOAD_SUBTITLE': {
        if (!auth.isExtensionPage) {
          const tabMedia = sender.tab?.id != null ? await getTabMedia(sender.tab.id) : [];
          const matchedSub = tabMedia.flatMap((m) => m.subtitles || []).find((s) => s.url === msg.subtitle?.url);
          if (!matchedSub) {
            sendResponse({ success: false, error: 'Forbidden: subtitle not found in verified tab store' });
            return;
          }
          const res = await startSubtitleDownload(msg.title, matchedSub);
          sendResponse(res);
          return;
        }
        const res = await startSubtitleDownload(msg.title, msg.subtitle);
        sendResponse(res);
        return;
      }

      case 'DOWNLOAD_THUMBNAIL': {
        if (!auth.isExtensionPage) {
          const tabMedia = sender.tab?.id != null ? await getTabMedia(sender.tab.id) : [];
          const allowedThumbs = tabMedia.flatMap((m) => buildThumbnailOptions(m));
          const matchedThumb = allowedThumbs.find((t) => t.url === msg.thumbnail?.url);
          if (!matchedThumb) {
            sendResponse({ success: false, error: 'Forbidden: thumbnail not found in verified tab store' });
            return;
          }
          const res = await startThumbnailDownload(msg.title, matchedThumb, {});
          sendResponse(res);
          return;
        }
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
          await updateJob(job.id, { status: 'paused', state: 'paused', speedBps: 0, eta: 0, error: '', recovered: false, userPaused: true });
          await drainQueue().catch(() => {});
        }
        sendResponse({ ok: true });
        return;
      }

      case 'PAUSE_ALL_JOBS': {
        const jobs = await listJobs();
        let pausedCount = 0;
        for (const job of jobs) {
          if (
            job.status === 'downloading' ||
            job.status === 'queued' ||
            job.status === 'waiting' ||
            job.status === 'waiting_network'
          ) {
            if (job.engine === 'native') {
              await pauseNativeDownload(job.id);
            } else {
              sendToEngineHost({ action: 'PAUSE_ENGINE_JOB', jobId: job.id }).catch(() => {});
            }
            await updateJob(job.id, {
              status: 'paused',
              state: 'paused',
              speedBps: 0,
              eta: 0,
              error: '',
              recovered: false,
              userPaused: true
            });
            pausedCount += 1;
          }
        }
        await syncGlobalDownloadBadge(await listJobs());
        sendResponse({ ok: true, paused: pausedCount });
        return;
      }

      case 'RESUME_ALL_JOBS': {
        const jobs = await listJobs();
        let queuedCount = 0;
        for (const j of jobs) {
          if (
            j.engine === 'browser' &&
            (j.status === 'paused' || j.status === 'waiting' || j.status === 'waiting_network' || j.recovered)
          ) {
            await updateJob(j.id, {
              status: 'queued',
              state: 'queued',
              userPaused: false,
              recovered: false,
              error: 'Queued — waiting for parallel slot'
            });
            queuedCount += 1;
          } else if (j.engine === 'browser' && j.status === 'needs_refresh') {
            await resumeBrowserJob(j.id, { forceRefresh: true, acceptRestart: false }).catch(() => {});
            queuedCount += 1;
          }
        }
        await dismissRecoveryBanner();
        await drainQueue();
        sendResponse({ ok: true, resumed: queuedCount });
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
              await updateJob(job.id, { status: 'downloading', state: 'downloading', error: '', recovered: false, userPaused: false });
            } else {
              await updateJob(job.id, { status: 'error', state: 'failed', error: 'Companion offline — cannot resume' });
            }
            sendResponse({ ok: Boolean(resumed) });
            return;
          }
          const res = await resumeBrowserJob(job.id, {
            forceRefresh: Boolean(msg.forceRefresh) || job.status === 'needs_refresh',
            acceptRestart: Boolean(msg.acceptRestart)
          });
          sendResponse(res);
          return;
        }
        sendResponse({ ok: false });
        return;
      }

      case 'REFRESH_JOB': {
        const res = await resumeBrowserJob(msg.jobId, {
          forceRefresh: true,
          acceptRestart: Boolean(msg.acceptRestart)
        });
        sendResponse(res);
        return;
      }

      case 'RESUME_ALL_RECOVERED': {
        const jobs = await listJobs();
        const targets = jobs.filter(
          (j) =>
            j.engine === 'browser' &&
            (j.recovered || j.status === 'paused' || j.status === 'needs_refresh' || j.status === 'waiting')
        );
        for (const j of targets) {
          if (j.status === 'needs_refresh') {
            await resumeBrowserJob(j.id, { forceRefresh: true, acceptRestart: false }).catch(() => {});
          } else {
            await updateJob(j.id, {
              status: 'queued',
              state: 'queued',
              userPaused: false,
              recovered: false,
              error: 'Queued — waiting for parallel slot'
            });
          }
        }
        await dismissRecoveryBanner();
        await drainQueue();
        sendResponse({ ok: true, resumed: targets.length, total: targets.length });
        return;
      }

      case 'SET_JOB_PRIORITY': {
        const jobId = msg.jobId;
        const priority = normalizePriority(msg.priority);
        if (jobId) {
          await updateJob(jobId, { priority });
          await drainQueue().catch(() => {});
        }
        sendResponse({ ok: true, priority });
        return;
      }

      case 'RENAME_JOB': {
        const jobId = msg.jobId;
        const job = jobId ? await getJob(jobId) : null;
        if (!job) {
          sendResponse({ ok: false, error: 'Job not found' });
          return;
        }
        if (job.status === 'completed' || job.state === 'done') {
          sendResponse({ ok: false, error: 'Cannot rename a completed download' });
          return;
        }
        const safeName = sanitizeCustomFilename(msg.filename, job.ext || 'mp4');
        await updateJob(jobId, { filename: safeName });
        if (job.engine !== 'native') {
          await sendToEngineHost({
            action: 'RENAME_ENGINE_JOB',
            jobId,
            filename: safeName
          }).catch(() => {});
        }
        sendResponse({ ok: true, filename: safeName });
        return;
      }

      case 'SET_MAX_PARALLEL': {
        const maxParallelDownloads = Math.max(1, Math.min(10, Math.round(Number(msg.maxParallelDownloads) || 2)));
        const next = await saveSettings({ maxParallelDownloads });
        await drainQueue().catch(() => {});
        sendResponse({ ok: true, maxParallelDownloads: next.maxParallelDownloads });
        return;
      }

      case 'GET_RECOVERY_BANNER': {
        sendResponse({ banner: await getRecoveryBanner() });
        return;
      }

      case 'DISMISS_RECOVERY_BANNER': {
        await dismissRecoveryBanner();
        sendResponse({ ok: true });
        return;
      }

      case 'SET_SPEED_LIMIT': {
        const bytesPerSec = Math.max(0, Number(msg.bytesPerSec) || 0);
        if (msg.jobId) {
          await updateJob(msg.jobId, { speedLimitBps: bytesPerSec });
        } else {
          await saveSettings({ speedLimitBps: bytesPerSec });
        }
        await sendToEngineHost({
          action: 'SET_SPEED_LIMIT',
          jobId: msg.jobId || '',
          bytesPerSec
        }).catch(() => {});
        sendResponse({ ok: true });
        return;
      }

      case 'SET_JOB_CONNECTIONS': {
        const jobId = msg.jobId;
        const connections = Math.max(1, Math.min(16, Number(msg.connections) || 4));
        if (jobId) {
          await updateJob(jobId, { connections });
          await sendToEngineHost({
            action: 'SET_JOB_CONNECTIONS',
            jobId,
            connections
          }).catch(() => {});
        }
        sendResponse({ ok: true, connections });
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
          await drainQueue().catch(() => {});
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
          sendToEngineHost({ action: 'CANCEL_ENGINE_JOB', jobId: job.id }).catch(() => {});
          await clearHeaderRules(job.id);
          await deleteJob(job.id);
          const res = await startDownloadJob({
            media: { ...job.media, thumbnail: job.thumbnail || job.media.thumbnail || '' },
            format: job.format,
            priority: job.priority || 'normal',
            customFilename: job.filename || '',
            speedLimitBps: job.speedLimitBps || 0,
            connections: job.connections || 0
          });
          sendResponse(res);
          return;
        }
        sendResponse({ success: false, error: 'Original media metadata unavailable for retry' });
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
        if (msg.patch && msg.patch.maxParallelDownloads !== undefined) {
          await drainQueue().catch(() => {});
        }
        sendResponse({ ok: true, settings: next });
        return;
      }

      case 'OFFSCREEN_PROGRESS': {
        const state = msg.state || '';
        const status = msg.status
          || (state ? stateToLegacyStatus(/** @type {any} */ (state)) : 'downloading');
        const now = Date.now();
        const speedBps = msg.speedBps ?? 0;
        const existing = await getJob(msg.jobId);
        const acc = speedPersistAcc.get(msg.jobId) || { lastPersistAt: 0, sumBps: 0, count: 0 };
        const persisted = accumulatePersistedSample(existing?.speedHistory || [], now, speedBps, acc);
        speedPersistAcc.set(msg.jobId, persisted.acc);

        // Global speed history (sum of all active downloading jobs' speeds)
        try {
          const allJobs = await listJobs();
          let totalBps = speedBps;
          for (const j of allJobs) {
            if (j.id !== msg.jobId && j.status === 'downloading' && (j.speedBps || 0) > 0) {
              totalBps += j.speedBps;
            }
          }
          const gKey = STORAGE_KEYS.GLOBAL_SPEED_HISTORY;
          const gStore = await chrome.storage.local.get(gKey);
          const gHist = Array.isArray(gStore[gKey]) ? gStore[gKey] : [];
          const gAcc = speedPersistAcc.get('__global__') || { lastPersistAt: 0, sumBps: 0, count: 0 };
          const gNext = accumulatePersistedSample(gHist, now, totalBps, gAcc);
          speedPersistAcc.set('__global__', gNext.acc);
          if (gNext.didPersist) {
            await chrome.storage.local.set({ [gKey]: gNext.history.slice(-PERSIST_RING_CAPACITY) });
          }
        } catch {
          // ignore
        }

        await updateJob(msg.jobId, {
          status,
          ...(state ? { state } : {}),
          ...(msg.resumable !== undefined ? { resumable: Boolean(msg.resumable) } : {}),
          ...(msg.errorCode !== undefined ? { errorCode: msg.errorCode } : {}),
          ...(msg.error !== undefined ? { error: msg.error } : {}),
          ...(msg.restartReason ? { restartReason: msg.restartReason } : {}),
          ...(msg.validators ? { validators: msg.validators } : {}),
          ...(msg.chunkMap !== undefined ? { chunkMap: String(msg.chunkMap || '') } : {}),
          ...(msg.connections !== undefined ? { connections: Number(msg.connections) || 0 } : {}),
          ...(msg.speedLimitBps !== undefined ? { speedLimitBps: Number(msg.speedLimitBps) || 0 } : {}),
          ...(persisted.didPersist ? { speedHistory: persisted.history } : {}),
          progress: msg.progress ?? 0,
          speedBps,
          eta: msg.eta ?? 0,
          downloadedBytes: msg.downloadedBytes ?? 0,
          totalBytes: msg.totalBytes ?? 0,
          segmentsDone: msg.segmentsDone ?? 0,
          segmentsTotal: msg.segmentsTotal ?? 0,
          lastActivityAt: now,
          recovered: false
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
        const errState = msg.state || 'failed';
        const errCode = msg.errorCode || '';
        const isNeedsRefresh = errState === 'needs_refresh' || errCode === 'url_expired';
        const legacyStatus = isNeedsRefresh
          ? 'needs_refresh'
          : stateToLegacyStatus(/** @type {any} */ (errState));

        await updateJob(msg.jobId, {
          status: legacyStatus,
          state: errState,
          errorCode: errCode,
          speedBps: 0,
          eta: 0,
          error: msg.error || 'Download failed'
        });

        if (isNeedsRefresh) {
          // Keep DNR rules briefly; auto-refresh will re-register cleanly
          sendResponse({ ok: true });
          autoRefreshOnExpiry(msg.jobId).catch(() => {});
          return;
        }

        await clearHeaderRules(msg.jobId);
        flashBadge('!', '#DC2626');
        sendNotification('Download failed', msg.error || 'Stream download error');
        drainQueue().catch(() => {});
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
