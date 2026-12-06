// Dloader — MV3 Background Service Worker Entry Point

import {
  DEFAULT_SETTINGS,
  createId,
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

const QUEUE_KEY = 'dloader_queue';
const HISTORY_KEY = 'dloader_history';
const SETTINGS_KEY = 'dloader_settings';
const OFFSCREEN_URL = 'offscreen.html';

let offscreenCreating = null;

// Initialize network sniffer listeners synchronously on SW startup
initSniffer();

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get(SETTINGS_KEY);
  if (!existing[SETTINGS_KEY]) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: DEFAULT_SETTINGS });
  }
  await clearAllSessionRules();
});

// ----- Queue & History persistence (chrome.storage.session / local) -----

async function getQueue() {
  const res = await chrome.storage.session.get(QUEUE_KEY);
  return Array.isArray(res[QUEUE_KEY]) ? res[QUEUE_KEY] : [];
}

async function saveQueue(queue) {
  await chrome.storage.session.set({ [QUEUE_KEY]: queue });
}

async function updateJob(jobId, patch) {
  const queue = await getQueue();
  const idx = queue.findIndex((j) => j.id === jobId);
  if (idx === -1) return null;
  queue[idx] = { ...queue[idx], ...patch, updatedAt: Date.now() };
  await saveQueue(queue);
  return queue[idx];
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
    filename: entry.filename,
    title: entry.title,
    quality: entry.quality || '',
    ext: entry.ext || 'mp4',
    sizeBytes: entry.sizeBytes || 0,
    host: entry.host || '',
    sourceUrl: entry.sourceUrl || '',
    completedAt: Date.now()
  });
  if (history.length > 60) history.length = 60;
  await chrome.storage.local.set({ [HISTORY_KEY]: history });
}

// ----- Offscreen document lifecycle (state-locked against double-create) -----

async function ensureOffscreenDocument() {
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
    justification: 'Download and remux HLS/DASH and split video+audio streams into MP4.'
  });

  try {
    await offscreenCreating;
  } finally {
    offscreenCreating = null;
  }
}

// ----- Download orchestration -----

async function startDownloadJob({ media, format }) {
  const settings = await getSettings();
  const jobId = createId('job');
  const filename = sanitizeFilename(media.title, format.label, format.ext || 'mp4');
  const isDirect = format.protocol === 'direct' && !format.audioUrl;

  const job = {
    id: jobId,
    title: media.title || 'Video',
    filename,
    quality: format.label || '',
    ext: format.ext || 'mp4',
    host: media.host || '',
    sourceUrl: format.url,
    protocol: format.protocol || 'direct',
    status: 'downloading',
    progress: 0,
    speedBps: 0,
    downloadedBytes: 0,
    totalBytes: format.sizeBytes || 0,
    segmentsDone: 0,
    segmentsTotal: 0,
    downloadId: null,
    error: '',
    headers: media.headers || {},
    format,
    media,
    createdAt: Date.now()
  };

  const queue = await getQueue();
  queue.unshift(job);
  if (queue.length > 25) queue.length = 25;
  await saveQueue(queue);

  // Register DNR Referer/Origin header rules so hotlink-protected CDNs don't return 403
  const targetUrls = [format.url, format.audioUrl, media.sourceUrl].filter(Boolean);
  await registerHeaderRules(jobId, targetUrls, media.headers || {});

  if (isDirect) {
    try {
      const downloadId = await chrome.downloads.download({
        url: format.url,
        filename,
        saveAs: false,
        conflictAction: 'uniquify'
      });
      await updateJob(jobId, { downloadId, status: 'downloading' });
    } catch (err) {
      await clearHeaderRules(jobId);
      await updateJob(jobId, {
        status: 'error',
        error: err?.message || 'Download failed to start'
      });
    }
    return { success: true, jobId };
  }

  // HLS / DASH / Split video+audio → delegate to Offscreen Document
  try {
    await ensureOffscreenDocument();
    await chrome.runtime.sendMessage({
      target: 'offscreen',
      action: 'START_OFFSCREEN_DOWNLOAD',
      jobId,
      filename,
      format,
      headers: media.headers || {},
      threads: settings.threads || 4
    });
    return { success: true, jobId };
  } catch (err) {
    await clearHeaderRules(jobId);
    await updateJob(jobId, {
      status: 'error',
      error: err?.message || 'Offscreen processor failed'
    });
    return { success: false, error: err?.message || 'Offscreen failed' };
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

// Track native chrome.downloads progress & completion for direct + offscreen-finalized downloads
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
    }
    // Tell offscreen to revoke blob URL if it created one
    chrome.runtime.sendMessage({
      target: 'offscreen',
      action: 'REVOKE_BLOB_URL',
      jobId: job.id
    }).catch(() => {});
  } else if (delta.state?.current === 'interrupted') {
    await updateJob(job.id, {
      status: 'error',
      speedBps: 0,
      error: delta.error?.current || 'Download interrupted'
    });
    await clearHeaderRules(job.id);
    chrome.runtime.sendMessage({
      target: 'offscreen',
      action: 'REVOKE_BLOB_URL',
      jobId: job.id
    }).catch(() => {});
  }
});

// Keyboard shortcut: Ctrl+Shift+D downloads highest quality video on the active tab
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'QUICK_DOWNLOAD') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  const mediaList = await getTabMedia(tab.id);
  const first = mediaList.find((m) => !m.isDrm && m.formats?.length > 0);
  if (!first) return;
  await startDownloadJob({ media: first, format: first.formats[0] });
});

// ----- Runtime message router (async/await + return true) -----

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen') return false;

  (async () => {
    switch (msg.action) {
      case 'PAGE_META_UPDATE': {
        if (sender.tab?.id != null) {
          await setTabMeta(sender.tab.id, {
            title: msg.title,
            thumbnail: msg.thumbnail,
            duration: msg.duration,
            isDrm: msg.isDrm,
            subtitles: msg.subtitles,
            pageUrl: msg.pageUrl || sender.tab.url
          });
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

      case 'GET_TAB_STATE': {
        const tabId = msg.tabId;
        const [media, queue, history, settings] = await Promise.all([
          getTabMedia(tabId),
          getQueue(),
          getHistory(),
          getSettings()
        ]);
        sendResponse({ media, queue, history, settings });
        return;
      }

      case 'RESCAN_TAB': {
        const tabId = msg.tabId;
        if (tabId != null) {
          try {
            await chrome.tabs.sendMessage(tabId, { action: 'COLLECT_PAGE_MEDIA' });
          } catch {
            // Content script may not be loaded on chrome:// pages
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

      case 'PAUSE_JOB': {
        const queue = await getQueue();
        const job = queue.find((j) => j.id === msg.jobId);
        if (job) {
          if (job.protocol === 'direct' && job.downloadId) {
            await chrome.downloads.pause(job.downloadId).catch(() => {});
          } else {
            chrome.runtime.sendMessage({ target: 'offscreen', action: 'PAUSE_OFFSCREEN_JOB', jobId: job.id }).catch(() => {});
          }
          await updateJob(job.id, { status: 'paused', speedBps: 0 });
        }
        sendResponse({ ok: true });
        return;
      }

      case 'RESUME_JOB': {
        const queue = await getQueue();
        const job = queue.find((j) => j.id === msg.jobId);
        if (job) {
          if (job.protocol === 'direct' && job.downloadId) {
            await chrome.downloads.resume(job.downloadId).catch(() => {});
          } else {
            chrome.runtime.sendMessage({ target: 'offscreen', action: 'RESUME_OFFSCREEN_JOB', jobId: job.id }).catch(() => {});
          }
          await updateJob(job.id, { status: 'downloading' });
        }
        sendResponse({ ok: true });
        return;
      }

      case 'CANCEL_JOB': {
        const queue = await getQueue();
        const job = queue.find((j) => j.id === msg.jobId);
        if (job) {
          if (job.downloadId) {
            await chrome.downloads.cancel(job.downloadId).catch(() => {});
          }
          chrome.runtime.sendMessage({ target: 'offscreen', action: 'CANCEL_OFFSCREEN_JOB', jobId: job.id }).catch(() => {});
          await clearHeaderRules(job.id);
          await saveQueue(queue.filter((j) => j.id !== job.id));
        }
        sendResponse({ ok: true });
        return;
      }

      case 'RETRY_JOB': {
        const queue = await getQueue();
        const job = queue.find((j) => j.id === msg.jobId);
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
        await saveQueue(queue.filter((j) => j.status === 'downloading' || j.status === 'paused' || j.status === 'muxing'));
        sendResponse({ ok: true });
        return;
      }

      case 'CLEAR_HISTORY': {
        await chrome.storage.local.set({ [HISTORY_KEY]: [] });
        sendResponse({ ok: true });
        return;
      }

      case 'OPEN_DOWNLOAD': {
        if (msg.downloadId) {
          await chrome.downloads.open(msg.downloadId).catch(() => {});
        }
        sendResponse({ ok: true });
        return;
      }

      case 'SHOW_DOWNLOAD': {
        if (msg.downloadId) {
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

      // ---- Offscreen progress & completion callbacks ----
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
        try {
          const downloadId = await chrome.downloads.download({
            url: msg.blobUrl,
            filename: msg.filename,
            saveAs: false,
            conflictAction: 'uniquify'
          });
          await updateJob(msg.jobId, {
            downloadId,
            filename: msg.filename,
            totalBytes: msg.sizeBytes || 0,
            progress: 99,
            status: 'downloading'
          });
          sendResponse({ ok: true, downloadId });
        } catch (err) {
          await updateJob(msg.jobId, {
            status: 'error',
            error: err?.message || 'Failed to save merged file'
          });
          await clearHeaderRules(msg.jobId);
          sendResponse({ ok: false, error: err?.message });
        }
        return;
      }

      case 'OFFSCREEN_ERROR': {
        await updateJob(msg.jobId, {
          status: 'error',
          speedBps: 0,
          error: msg.error || 'Download failed'
        });
        await clearHeaderRules(msg.jobId);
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
