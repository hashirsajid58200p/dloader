// Native Messaging Bridge for Dloader Companion (com.dloader.host)
// Handles yt-dlp + ffmpeg extraction, high-speed native downloads, and live JSON progress streaming.

import { createId } from '../shared/schema.js';

const HOST_NAME = 'com.dloader.host';

let port = null;
let statusCache = {
  connected: false,
  checked: false,
  ytDlp: null,
  ffmpeg: false,
  aria2c: false,
  downloadDir: ''
};

const pendingRequests = new Map(); // reqId -> { resolve, timer }
const downloadHandlers = new Map(); // jobId -> { onProgress, onComplete, onError }

function handleHostMessage(msg) {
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

function connectPort() {
  if (port) return port;
  if (typeof chrome === 'undefined' || !chrome.runtime?.connectNative) return null;

  try {
    const p = chrome.runtime.connectNative(HOST_NAME);
    p.onMessage.addListener(handleHostMessage);
    p.onDisconnect.addListener(() => {
      port = null;
      statusCache = { ...statusCache, connected: false, checked: true };
      for (const [id, pending] of pendingRequests.entries()) {
        clearTimeout(pending.timer);
        pending.resolve({ ok: false, error: 'Native host disconnected' });
        pendingRequests.delete(id);
      }
      for (const [jobId, handler] of downloadHandlers.entries()) {
        handler.onError?.('Native companion disconnected');
        downloadHandlers.delete(jobId);
      }
    });
    port = p;
    return port;
  } catch {
    port = null;
    return null;
  }
}

function sendRpc(payload, timeoutMs = 25000) {
  const p = connectPort();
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

export async function pingNativeHost(force = false) {
  if (statusCache.checked && statusCache.connected && !force) {
    return statusCache;
  }
  const resp = await sendRpc({ action: 'PING' }, 4000);
  statusCache = {
    connected: Boolean(resp?.ok),
    checked: true,
    ytDlp: resp?.ytDlp || null,
    ffmpeg: Boolean(resp?.ffmpeg),
    aria2c: Boolean(resp?.aria2c),
    downloadDir: resp?.downloadDir || ''
  };
  await chrome.storage.session.set({ dloader_native_status: statusCache }).catch(() => {});
  return statusCache;
}

export function getCachedNativeStatus() {
  return statusCache;
}

export async function extractViaNative(url, headers = {}) {
  const status = await pingNativeHost(false);
  if (!status.connected) return null;

  const resp = await sendRpc({ action: 'EXTRACT', url, headers }, 26000);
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

export async function startNativeDownload({ jobId, url, filename, format, headers, threads }, callbacks) {
  const status = await pingNativeHost(false);
  if (!status.connected) return false;

  const p = connectPort();
  if (!p) return false;

  downloadHandlers.set(jobId, callbacks);
  try {
    p.postMessage({
      action: 'DOWNLOAD',
      jobId,
      url,
      filename,
      format,
      headers,
      threads: threads || 8
    });
    return true;
  } catch {
    downloadHandlers.delete(jobId);
    return false;
  }
}

export function cancelNativeDownload(jobId) {
  downloadHandlers.delete(jobId);
  if (port) {
    try {
      port.postMessage({ action: 'CANCEL', jobId });
    } catch {
      // ignore
    }
  }
}

export function openNativePath(filePath, reveal = false) {
  const p = connectPort();
  if (!p) return false;
  try {
    p.postMessage({ action: 'OPEN_PATH', filePath, reveal });
    return true;
  } catch {
    return false;
  }
}
