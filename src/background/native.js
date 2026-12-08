// Dloader Native Companion Bridge
// Transport 1 (Primary): Localhost HTTP Daemon (127.0.0.1:47921) — works on Flatpak Firefox, Snap, Chrome, Edge!
// Transport 2 (Fallback): Chrome/Firefox Native Messaging (com.dloader.host)

import { COMPANION_DAEMON_URL, NATIVE_HOST_NAME, STORAGE_KEYS } from '../shared/constants.js';
import { createId } from '../shared/schema.js';

const HOST_NAME = NATIVE_HOST_NAME;
const DAEMON_URL = COMPANION_DAEMON_URL;

let port = null;
let pollTimer = null;

let statusCache = {
  connected: false,
  checked: false,
  transport: null, // 'http' | 'stdio' | null
  ytDlp: null,
  ffmpeg: false,
  aria2c: false,
  downloadDir: ''
};

const pendingRequests = new Map(); // reqId -> { resolve, timer }
const downloadHandlers = new Map(); // jobId -> { onProgress, onComplete, onError, transport }

// ----- Transport 1: Localhost HTTP Daemon (Flatpak-safe) -----

async function httpJson(path, { method = 'GET', body = null, timeoutMs = 4000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const opts = {
      method,
      signal: controller.signal,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    };
    const resp = await fetch(`${DAEMON_URL}${path}`, opts);
    clearTimeout(timer);
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    clearTimeout(timer);
    return null;
  }
}

function ensureHttpJobPoller() {
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    const httpJobIds = [...downloadHandlers.entries()]
      .filter(([, h]) => h.transport === 'http')
      .map(([id]) => id);

    if (httpJobIds.length === 0) {
      clearInterval(pollTimer);
      pollTimer = null;
      return;
    }

    const res = await httpJson('/api/jobs', { timeoutMs: 3000 });
    if (!res?.ok || !res.jobs) return;

    for (const jobId of httpJobIds) {
      const handler = downloadHandlers.get(jobId);
      const j = res.jobs[jobId];
      if (!handler || !j) continue;

      if (j.status === 'completed') {
        downloadHandlers.delete(jobId);
        handler.onComplete?.(j);
      } else if (j.status === 'fallback_browser') {
        downloadHandlers.delete(jobId);
        httpJson('/api/cancel', { method: 'POST', body: { jobId }, timeoutMs: 2000 }).catch(() => {});
        handler.onFallbackBrowser?.(j.error || 'Switching to Browser Engine');
      } else if (j.status === 'error') {
        downloadHandlers.delete(jobId);
        handler.onError?.(j.error || 'Download failed');
      } else if (j.status === 'paused') {
        downloadHandlers.delete(jobId);
        handler.onProgress?.(j);
      } else {
        // downloading | muxing | waiting (auto-resume keeps polling!)
        handler.onProgress?.(j);
      }
    }
  }, 500);
}

// ----- Transport 2: Native Messaging stdio fallback -----

function handleStdioMessage(msg) {
  if (!msg || !msg.type) return;

  if ((msg.type === 'PING_RESULT' || msg.type === 'EXTRACT_RESULT') && msg.reqId) {
    const pending = pendingRequests.get(msg.reqId);
    if (pending) {
      clearTimeout(pending.timer);
      pendingRequests.delete(msg.reqId);
      pending.resolve(msg);
    }
    return;
  }

  const jobId = msg.jobId;
  const handler = jobId ? downloadHandlers.get(jobId) : null;
  if (!handler) return;

  if (msg.type === 'DOWNLOAD_PROGRESS') {
    handler.onProgress?.(msg);
  } else if (msg.type === 'DOWNLOAD_COMPLETE') {
    downloadHandlers.delete(jobId);
    handler.onComplete?.(msg);
  } else if (msg.type === 'DOWNLOAD_ERROR') {
    downloadHandlers.delete(jobId);
    handler.onError?.(msg.error || 'Native download failed');
  }
}

function connectStdioPort() {
  if (port) return port;
  if (typeof chrome === 'undefined' || !chrome.runtime?.connectNative) return null;

  try {
    const p = chrome.runtime.connectNative(HOST_NAME);
    p.onMessage.addListener(handleStdioMessage);
    p.onDisconnect.addListener(() => {
      port = null;
      if (statusCache.transport === 'stdio') {
        statusCache = { ...statusCache, connected: false, checked: true, transport: null };
      }
      for (const [id, pending] of pendingRequests.entries()) {
        clearTimeout(pending.timer);
        pending.resolve({ ok: false, error: 'Native host disconnected' });
        pendingRequests.delete(id);
      }
      for (const [jobId, handler] of downloadHandlers.entries()) {
        if (handler.transport === 'stdio') {
          handler.onError?.('Native companion disconnected');
          downloadHandlers.delete(jobId);
        }
      }
    });
    port = p;
    return port;
  } catch {
    port = null;
    return null;
  }
}

function sendStdioRpc(payload, timeoutMs = 25000) {
  const p = connectStdioPort();
  if (!p) return Promise.resolve({ ok: false, error: 'Native host unavailable' });

  const reqId = createId('rpc');
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(reqId);
      resolve({ ok: false, error: 'Native host timed out' });
    }, timeoutMs);

    pendingRequests.set(reqId, { resolve, timer });
    try {
      p.postMessage({ ...payload, reqId });
    } catch (err) {
      clearTimeout(timer);
      pendingRequests.delete(reqId);
      resolve({ ok: false, error: err?.message || 'Post failed' });
    }
  });
}

// ----- Public Unified Companion API -----

export async function pingNativeHost(force = false) {
  if (statusCache.checked && statusCache.connected && !force) {
    return statusCache;
  }

  // 1. Try Localhost HTTP Daemon first (Flatpak Firefox, Snap, Chrome, Edge)
  const httpPing = await httpJson('/api/ping', { timeoutMs: 1800 });
  if (httpPing?.ok) {
    statusCache = {
      connected: true,
      checked: true,
      transport: 'http',
      ytDlp: httpPing.ytDlp || null,
      ffmpeg: Boolean(httpPing.ffmpeg),
      aria2c: Boolean(httpPing.aria2c),
      downloadDir: httpPing.downloadDir || ''
    };
    await chrome.storage.session.set({ [STORAGE_KEYS.NATIVE_STATUS]: statusCache }).catch(() => {});
    return statusCache;
  }

  // 2. Fallback to Native Messaging stdio
  const stdioPing = await sendStdioRpc({ action: 'PING' }, 2500);
  statusCache = {
    connected: Boolean(stdioPing?.ok),
    checked: true,
    transport: stdioPing?.ok ? 'stdio' : null,
    ytDlp: stdioPing?.ytDlp || null,
    ffmpeg: Boolean(stdioPing?.ffmpeg),
    aria2c: Boolean(stdioPing?.aria2c),
    downloadDir: stdioPing?.downloadDir || ''
  };
  await chrome.storage.session.set({ [STORAGE_KEYS.NATIVE_STATUS]: statusCache }).catch(() => {});
  return statusCache;
}

export function getCachedNativeStatus() {
  return statusCache;
}

export async function extractViaNative(url, headers = {}, proxy = '') {
  const status = await pingNativeHost(false);
  if (!status.connected) return null;

  let resp = null;
  if (status.transport === 'http') {
    resp = await httpJson('/api/extract', {
      method: 'POST',
      body: { url, headers, proxy: proxy || '' },
      timeoutMs: 25000
    });
  } else {
    resp = await sendStdioRpc({ action: 'EXTRACT', url, headers }, 25000);
  }

  if (!resp?.ok || !resp.media) return null;

  const m = resp.media;
  return {
    dedupKey: m.id ? `native_${m.id}` : `native_${url}`,
    sourceUrl: m.sourceUrl || url,
    title: m.title || 'Video',
    thumbnail: m.thumbnail || '',
    duration: m.duration || 0,
    protocol: 'native',
    headers,
    formats: (m.formats || []).map((f) => ({ id: createId('fmt'), ...f })),
    subtitles: m.subtitles || []
  };
}

export async function startNativeDownload({ jobId, url, filename, title, host, format, headers, proxy, threads }, callbacks) {
  const status = await pingNativeHost(false);
  if (!status.connected) return false;

  if (status.transport === 'http') {
    downloadHandlers.set(jobId, { ...callbacks, transport: 'http' });
    const res = await httpJson('/api/download', {
      method: 'POST',
      body: { jobId, url, filename, title, host, format, headers, proxy: proxy || '', threads: threads || 8 },
      timeoutMs: 5000
    });
    if (!res?.ok) {
      downloadHandlers.delete(jobId);
      return false;
    }
    ensureHttpJobPoller();
    return true;
  }

  const p = connectStdioPort();
  if (!p) return false;
  downloadHandlers.set(jobId, { ...callbacks, transport: 'stdio' });
  try {
    p.postMessage({ action: 'DOWNLOAD', jobId, url, filename, format, headers, threads: threads || 8 });
    return true;
  } catch {
    downloadHandlers.delete(jobId);
    return false;
  }
}

export async function pauseNativeDownload(jobId) {
  downloadHandlers.delete(jobId);
  const status = await pingNativeHost(false);
  if (!status.connected || status.transport !== 'http') return false;
  const res = await httpJson('/api/pause', { method: 'POST', body: { jobId }, timeoutMs: 5000 });
  return Boolean(res?.ok);
}

export async function resumeNativeDownload(jobId, fallbackPayload, callbacks) {
  const status = await pingNativeHost(false);
  if (!status.connected || status.transport !== 'http') return false;

  downloadHandlers.set(jobId, { ...callbacks, transport: 'http' });
  const res = await httpJson('/api/resume', {
    method: 'POST',
    body: { jobId, ...(fallbackPayload || {}) },
    timeoutMs: 5000
  });
  if (!res?.ok) {
    downloadHandlers.delete(jobId);
    return false;
  }
  ensureHttpJobPoller();
  return true;
}

export async function fetchNativeJobs() {
  const status = await pingNativeHost(false);
  if (!status.connected || status.transport !== 'http') return null;
  const res = await httpJson('/api/jobs', { timeoutMs: 3000 });
  return res?.ok ? res.jobs || {} : null;
}

export function attachNativeJobCallbacks(jobId, callbacks) {
  if (statusCache.transport !== 'http') return;
  if (!downloadHandlers.has(jobId)) {
    downloadHandlers.set(jobId, { ...callbacks, transport: 'http' });
    ensureHttpJobPoller();
  }
}

export function cancelNativeDownload(jobId) {
  const handler = downloadHandlers.get(jobId);
  downloadHandlers.delete(jobId);

  if (handler?.transport === 'http' || statusCache.transport === 'http') {
    httpJson('/api/cancel', { method: 'POST', body: { jobId }, timeoutMs: 3000 }).catch(() => {});
    return;
  }
  if (port) {
    try {
      port.postMessage({ action: 'CANCEL', jobId });
    } catch {
      // ignore
    }
  }
}

export function openNativePath(filePath, reveal = false) {
  if (statusCache.transport === 'http') {
    httpJson('/api/open', { method: 'POST', body: { filePath, reveal }, timeoutMs: 3000 }).catch(() => {});
    return true;
  }
  const p = connectStdioPort();
  if (!p) return false;
  try {
    p.postMessage({ action: 'OPEN_PATH', filePath, reveal });
    return true;
  } catch {
    return false;
  }
}
