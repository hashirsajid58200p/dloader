// Dloader Persistent Download Manager Page (Full-tab UI + Persistent Browser Worker on Firefox)

import {
  DEFAULT_SETTINGS,
  formatBytes,
  formatEta,
  formatSpeed
} from '../shared/schema.js';
import {
  cancelProcessorJob,
  pauseProcessorJob,
  resumeProcessorJob,
  revokeProcessorBlob,
  runProcessorJob
} from '../engine/processor.js';

const els = {
  enginePill: document.getElementById('mgr-engine-pill'),
  queueCount: document.getElementById('mgr-queue-count'),
  queue: document.getElementById('mgr-queue'),
  history: document.getElementById('mgr-history'),
  clearDone: document.getElementById('mgr-clear-done'),
  clearHistory: document.getElementById('mgr-clear-history')
};

function sendMsg(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (resp) => {
      if (chrome.runtime.lastError) resolve(null);
      else resolve(resp);
    });
  });
}

function applyTheme(mode) {
  document.documentElement.classList.toggle('light', mode === 'light');
  document.documentElement.classList.toggle('dark', mode !== 'light');
}

function renderEngine(status) {
  if (status?.connected) {
    const extras = [status.ytDlp ? `yt-dlp ${status.ytDlp}` : 'yt-dlp', status.aria2c ? 'aria2c' : null].filter(Boolean).join(' · ');
    els.enginePill.textContent = `Native · ${extras}`;
    els.enginePill.className = 'px-2.5 py-1 rounded-md bg-raised border border-positive/30 text-[12px] text-positive font-mono';
  } else {
    els.enginePill.textContent = 'Browser Mode (keep tab open for large HLS)';
    els.enginePill.className = 'px-2.5 py-1 rounded-md bg-raised border border-line text-[12px] text-ink-secondary font-mono';
  }
}

function renderQueue(jobs) {
  els.queue.replaceChildren();
  const active = jobs.filter((j) => j.status === 'downloading' || j.status === 'muxing' || j.status === 'paused').length;
  els.queueCount.textContent = `${active} active · ${jobs.length} total`;
  document.title = active > 0 ? `(${active}) Dloader — Download Manager` : 'Dloader — Download Manager';

  if (jobs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'bg-surface border border-line rounded-lg py-10 flex flex-col items-center justify-center gap-3 text-center';
    empty.innerHTML = `
      <img src="images/mascot-ready.png" alt="" class="w-24 h-24 object-contain" />
      <p class="text-[13px] font-medium text-ink">No active downloads</p>
    `;
    els.queue.appendChild(empty);
    return;
  }

  for (const job of jobs) {
    const card = document.createElement('div');
    card.className = 'bg-surface border border-line rounded-lg p-4 flex flex-col gap-2.5';

    const top = document.createElement('div');
    top.className = 'flex items-start justify-between gap-3';

    const info = document.createElement('div');
    info.className = 'min-w-0 flex-1';

    const title = document.createElement('p');
    title.className = 'text-[13px] font-medium text-ink truncate';
    title.textContent = job.filename;

    const sub = document.createElement('p');
    sub.className = 'mt-1 text-[12px] font-mono tabular-nums text-ink-muted';
    if (job.status === 'error') {
      sub.className = 'mt-1 text-[12px] text-negative';
      sub.textContent = job.error || 'Download failed';
    } else if (job.status === 'completed') {
      sub.className = 'mt-1 text-[12px] font-mono tabular-nums text-positive';
      sub.textContent = ['Done', formatBytes(job.totalBytes), job.engine === 'native' ? 'Native' : 'Browser'].filter(Boolean).join(' · ');
    } else if (job.status === 'muxing') {
      sub.textContent = 'Merging video & audio…';
    } else if (job.status === 'paused') {
      sub.textContent = `Paused · ${job.progress || 0}%`;
    } else {
      const parts = [`${job.progress || 0}%`];
      if (job.speedBps > 0) parts.push(formatSpeed(job.speedBps));
      if (job.eta > 0) parts.push(`ETA ${formatEta(job.eta)}`);
      if (job.segmentsTotal > 0) parts.push(`${job.segmentsDone}/${job.segmentsTotal} chunks`);
      else if (job.downloadedBytes > 0) {
        parts.push(job.totalBytes > 0 ? `${formatBytes(job.downloadedBytes)} / ${formatBytes(job.totalBytes)}` : formatBytes(job.downloadedBytes));
      }
      sub.textContent = parts.join(' · ');
    }

    info.append(title, sub);

    const actions = document.createElement('div');
    actions.className = 'flex items-center gap-1.5 shrink-0';

    if (job.status === 'completed' && (job.filePath || job.downloadId)) {
      const openBtn = actionBtn('Show in folder', () => sendMsg({ action: 'SHOW_DOWNLOAD', filePath: job.filePath, downloadId: job.downloadId }));
      actions.appendChild(openBtn);
    } else if (job.status === 'error') {
      actions.appendChild(actionBtn('Retry', () => sendMsg({ action: 'RETRY_JOB', jobId: job.id })));
    } else if (job.status === 'downloading' && job.engine !== 'native') {
      actions.appendChild(actionBtn('Pause', () => sendMsg({ action: 'PAUSE_JOB', jobId: job.id })));
    } else if (job.status === 'paused' && job.engine !== 'native') {
      actions.appendChild(actionBtn('Resume', () => sendMsg({ action: 'RESUME_JOB', jobId: job.id })));
    }

    actions.appendChild(actionBtn('Cancel', () => sendMsg({ action: 'CANCEL_JOB', jobId: job.id }), true));

    top.append(info, actions);
    card.appendChild(top);

    if (job.status !== 'completed') {
      const track = document.createElement('div');
      track.className = 'w-full h-2 rounded-full bg-raised overflow-hidden';
      const fill = document.createElement('div');
      const color = job.status === 'error' ? 'bg-negative' : (job.status === 'paused' ? 'bg-ink-muted' : 'bg-accent');
      fill.className = `h-full rounded-full ${color} transition-[width] duration-200`;
      fill.style.width = `${Math.max(2, Math.min(100, job.progress || 0))}%`;
      track.appendChild(fill);
      card.appendChild(track);
    }

    els.queue.appendChild(card);
  }
}

function renderHistory(items) {
  els.history.replaceChildren();
  if (!items || items.length === 0) {
    const p = document.createElement('p');
    p.className = 'text-[12px] text-ink-muted py-4';
    p.textContent = 'No completed downloads yet';
    els.history.appendChild(p);
    return;
  }

  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'bg-surface border border-line rounded-lg px-4 py-3 flex items-center justify-between gap-3';

    const left = document.createElement('div');
    left.className = 'min-w-0 flex-1';
    const name = document.createElement('p');
    name.className = 'text-[13px] font-medium text-ink truncate';
    name.textContent = item.filename;
    const meta = document.createElement('p');
    meta.className = 'mt-0.5 text-[11px] font-mono tabular-nums text-ink-muted';
    meta.textContent = [item.quality, formatBytes(item.sizeBytes), item.host].filter(Boolean).join(' · ');
    left.append(name, meta);

    const actions = document.createElement('div');
    actions.className = 'flex items-center gap-1.5 shrink-0';
    if (item.filePath || item.downloadId) {
      actions.appendChild(actionBtn('Open', () => sendMsg({ action: 'OPEN_DOWNLOAD', filePath: item.filePath, downloadId: item.downloadId })));
      actions.appendChild(actionBtn('Folder', () => sendMsg({ action: 'SHOW_DOWNLOAD', filePath: item.filePath, downloadId: item.downloadId })));
    }
    row.append(left, actions);
    els.history.appendChild(row);
  }
}

function actionBtn(text, onClick, danger = false) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = danger
    ? 'h-7 px-2.5 rounded-md bg-raised border border-line text-[11px] font-medium text-ink-secondary hover:text-negative transition-colors'
    : 'h-7 px-2.5 rounded-md bg-raised border border-line text-[11px] font-medium text-ink hover:bg-raised-hover transition-colors';
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

// Persistent Firefox browser-fallback worker listener (survives 30s Event Page sleep!)
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== 'manager_worker') return false;
  switch (msg.action) {
    case 'START_WORKER_DOWNLOAD':
      runProcessorJob(msg, {
        onProgress(jobId, data) {
          chrome.runtime.sendMessage({ action: 'OFFSCREEN_PROGRESS', jobId, ...data }).catch(() => {});
        },
        async onReadyForSave(jobId, payload) {
          await chrome.runtime.sendMessage({ action: 'OFFSCREEN_READY_FOR_SAVE', jobId, ...payload });
        },
        async onError(jobId, error) {
          chrome.runtime.sendMessage({ action: 'OFFSCREEN_ERROR', jobId, error }).catch(() => {});
        }
      });
      sendResponse({ ok: true });
      return true;
    case 'PAUSE_OFFSCREEN_JOB':
      pauseProcessorJob(msg.jobId);
      sendResponse({ ok: true });
      return true;
    case 'RESUME_OFFSCREEN_JOB':
      resumeProcessorJob(msg.jobId);
      sendResponse({ ok: true });
      return true;
    case 'CANCEL_OFFSCREEN_JOB':
      cancelProcessorJob(msg.jobId);
      sendResponse({ ok: true });
      return true;
    case 'REVOKE_BLOB_URL':
      revokeProcessorBlob(msg.jobId);
      sendResponse({ ok: true });
      return true;
    default:
      return false;
  }
});

async function refresh() {
  const [sess, loc, ping] = await Promise.all([
    chrome.storage.session.get(['dloader_queue', 'dloader_native_status']),
    chrome.storage.local.get(['dloader_history', 'dloader_settings']),
    sendMsg({ action: 'PING_NATIVE' })
  ]);
  const settings = { ...DEFAULT_SETTINGS, ...(loc.dloader_settings || {}) };
  applyTheme(settings.themeMode);
  renderEngine(ping?.nativeStatus || sess.dloader_native_status);
  renderQueue(sess.dloader_queue || []);
  renderHistory(loc.dloader_history || []);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session') {
    if (changes.dloader_queue) renderQueue(changes.dloader_queue.newValue || []);
    if (changes.dloader_native_status) renderEngine(changes.dloader_native_status.newValue);
  } else if (area === 'local') {
    if (changes.dloader_history) renderHistory(changes.dloader_history.newValue || []);
    if (changes.dloader_settings) applyTheme(changes.dloader_settings.newValue?.themeMode);
  }
});

els.clearDone.addEventListener('click', () => sendMsg({ action: 'CLEAR_COMPLETED_QUEUE' }));
els.clearHistory.addEventListener('click', () => sendMsg({ action: 'CLEAR_HISTORY' }));

document.addEventListener('DOMContentLoaded', refresh);
