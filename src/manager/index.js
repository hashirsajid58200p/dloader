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
    els.enginePill.className = 'h-8 px-3 rounded bg-raised border border-positive/25 text-[12px] text-positive font-mono inline-flex items-center leading-none';
  } else {
    els.enginePill.textContent = 'Browser Mode (keep tab open for large HLS)';
    els.enginePill.className = 'h-8 px-3 rounded bg-raised border border-line text-[12px] text-ink-secondary font-mono inline-flex items-center leading-none';
  }
}

function renderQueue(jobs) {
  els.queue.replaceChildren();
  const active = jobs.filter((j) => j.status === 'downloading' || j.status === 'muxing' || j.status === 'paused' || j.status === 'waiting').length;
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
    const isDone = job.status === 'completed';
    const isErr = job.status === 'error';
    const isMux = job.status === 'muxing';
    const isPaused = job.status === 'paused';
    const isWaiting = job.status === 'waiting';
    const pct = Math.max(0, Math.min(100, Math.round(job.progress || 0)));

    const card = document.createElement('div');
    card.className = 'bg-surface border border-line rounded-lg p-4 flex flex-col gap-3';

    const top = document.createElement('div');
    top.className = 'flex items-center justify-between gap-3';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'min-w-0 flex-1 flex items-center gap-2';

    if (isDone) {
      const okIcon = document.createElement('span');
      okIcon.className = 'icon-[lucide--check-circle-2] w-4 h-4 text-positive shrink-0';
      titleWrap.appendChild(okIcon);
    }

    const title = document.createElement('p');
    title.className = 'text-[13px] font-medium text-ink leading-none truncate';
    title.title = job.filename;
    title.textContent = job.filename;
    titleWrap.appendChild(title);

    const actions = document.createElement('div');
    actions.className = 'flex items-center gap-2 shrink-0';

    if (!isDone && !isErr) {
      const pctEl = document.createElement('span');
      const pctTone = (isMux || isWaiting) ? 'text-gold' : (isPaused ? 'text-ink-muted' : 'text-accent');
      pctEl.className = `text-[13px] font-mono font-semibold leading-none tabular-nums mr-1 ${pctTone}`;
      pctEl.textContent = `${pct}%`;
      actions.appendChild(pctEl);
    }

    if (isDone && (job.filePath || job.downloadId)) {
      actions.appendChild(actionBtn('Open', () => sendMsg({ action: 'OPEN_DOWNLOAD', filePath: job.filePath, downloadId: job.downloadId }), 'primary'));
      actions.appendChild(actionBtn('Show in folder', () => sendMsg({ action: 'SHOW_DOWNLOAD', filePath: job.filePath, downloadId: job.downloadId })));
    } else if (isErr) {
      actions.appendChild(actionBtn('Resume', () => sendMsg({ action: 'RETRY_JOB', jobId: job.id }), 'primary'));
    } else if (job.status === 'downloading') {
      actions.appendChild(actionBtn('Pause', () => sendMsg({ action: 'PAUSE_JOB', jobId: job.id })));
    } else if (isPaused || isWaiting) {
      actions.appendChild(actionBtn('Resume', () => sendMsg({ action: 'RESUME_JOB', jobId: job.id }), 'primary'));
    }

    actions.appendChild(actionBtn(isDone || isErr ? 'Remove' : 'Cancel', () => sendMsg({ action: 'CANCEL_JOB', jobId: job.id }), 'danger'));

    top.append(titleWrap, actions);
    card.appendChild(top);

    if (isDone) {
      const foot = document.createElement('div');
      foot.className = 'flex items-center justify-between text-[12px] font-mono leading-none tabular-nums text-ink-muted';
      const left = document.createElement('span');
      left.className = 'text-positive';
      left.textContent = ['Saved', formatBytes(job.totalBytes)].filter(Boolean).join(' · ');
      const right = document.createElement('span');
      right.textContent = job.engine === 'native' ? 'Native Engine' : 'Browser Engine';
      foot.append(left, right);
      card.appendChild(foot);
    } else {
      const track = document.createElement('div');
      track.className = 'dl-track';
      const fill = document.createElement('div');
      const stateCls = isErr
        ? 'is-error'
        : (isWaiting ? 'is-waiting' : (isPaused ? 'is-paused' : (isMux ? 'is-muxing' : 'is-active')));
      fill.className = `dl-fill ${stateCls}`;
      fill.style.width = `${Math.max(3, pct)}%`;
      track.appendChild(fill);
      card.appendChild(track);

      const foot = document.createElement('div');
      foot.className = 'flex items-center justify-between gap-3 text-[12px] font-mono leading-none tabular-nums';

      const leftStat = document.createElement('span');
      const rightStat = document.createElement('span');
      rightStat.className = 'text-ink-secondary shrink-0';

      if (isErr) {
        leftStat.className = 'text-negative font-sans';
        leftStat.textContent = job.error || 'Download failed';
      } else if (isWaiting) {
        leftStat.className = 'text-gold';
        leftStat.textContent = 'Waiting for internet — will auto-resume';
        if (job.downloadedBytes > 0) {
          rightStat.textContent = job.totalBytes > 0
            ? `${formatBytes(job.downloadedBytes)} / ${formatBytes(job.totalBytes)}`
            : formatBytes(job.downloadedBytes);
        }
      } else if (isMux) {
        leftStat.className = 'text-gold';
        leftStat.textContent = 'Merging audio & video';
      } else if (isPaused) {
        leftStat.className = 'text-ink-muted';
        leftStat.textContent = job.downloadedBytes > 0 && job.totalBytes > 0
          ? `${formatBytes(job.downloadedBytes)} / ${formatBytes(job.totalBytes)}`
          : 'Paused — saved on disk';
        rightStat.textContent = 'Paused';
      } else {
        leftStat.className = 'text-ink-muted';
        const leftParts = [];
        if (job.downloadedBytes > 0 && job.totalBytes > 0) {
          leftParts.push(`${formatBytes(job.downloadedBytes)} / ${formatBytes(job.totalBytes)}`);
        } else if (job.downloadedBytes > 0) {
          leftParts.push(formatBytes(job.downloadedBytes));
        }
        if (job.segmentsTotal > 0) leftParts.push(`${job.segmentsDone}/${job.segmentsTotal} chunks`);
        leftStat.textContent = leftParts.join(' · ') || 'Starting…';

        const rightParts = [];
        if (job.speedBps > 0) rightParts.push(formatSpeed(job.speedBps));
        if (job.eta > 0) rightParts.push(`${formatEta(job.eta)} left`);
        rightStat.textContent = rightParts.join(' · ');
      }

      foot.append(leftStat, rightStat);
      card.appendChild(foot);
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
    row.className = 'bg-surface border border-line rounded-lg p-4 flex items-center justify-between gap-3';

    const left = document.createElement('div');
    left.className = 'min-w-0 flex-1';
    const name = document.createElement('p');
    name.className = 'text-[13px] font-medium text-ink leading-none truncate';
    name.textContent = item.filename;
    const meta = document.createElement('p');
    meta.className = 'mt-1.5 text-[11px] font-mono leading-none tabular-nums text-ink-muted';
    meta.textContent = [item.quality, formatBytes(item.sizeBytes), item.host].filter(Boolean).join(' · ');
    left.append(name, meta);

    const actions = document.createElement('div');
    actions.className = 'flex items-center gap-2 shrink-0';
    if (item.filePath || item.downloadId) {
      actions.appendChild(actionBtn('Open', () => sendMsg({ action: 'OPEN_DOWNLOAD', filePath: item.filePath, downloadId: item.downloadId }), 'primary'));
      actions.appendChild(actionBtn('Folder', () => sendMsg({ action: 'SHOW_DOWNLOAD', filePath: item.filePath, downloadId: item.downloadId })));
    }
    row.append(left, actions);
    els.history.appendChild(row);
  }
}

function actionBtn(text, onClick, variant = 'neutral') {
  const b = document.createElement('button');
  b.type = 'button';
  if (variant === 'primary') {
    b.className = 'h-8 px-3 rounded bg-btn-bg hover:bg-btn-hover text-btn-fg text-[12px] font-medium inline-flex items-center justify-center leading-none active:scale-[0.97] transition-[background-color,transform]';
  } else if (variant === 'danger') {
    b.className = 'h-8 px-3 rounded bg-raised border border-line text-[12px] font-medium text-ink-secondary hover:text-negative inline-flex items-center justify-center leading-none transition-colors';
  } else {
    b.className = 'h-8 px-3 rounded bg-raised border border-line text-[12px] font-medium text-ink hover:bg-raised-hover inline-flex items-center justify-center leading-none transition-colors';
  }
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
