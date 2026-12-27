// Dloader Download Manager — IDM-style queue (journal view) + Firefox engine host

import { STORAGE_KEYS } from '../shared/constants.js';
import {
  DEFAULT_SETTINGS,
  formatBytes,
  formatSpeed
} from '../shared/schema.js';
import { LIVE_RING_CAPACITY, pushSpeedSample } from '../shared/speed-samples.js';
import { isJobStorageChange, listJobs } from '../shared/storage.js';
import { initEngineHostBridge } from '../engine/host-bridge.js';
import { sortJobsByQueuePriority } from '../background/queue-scheduler.js';
import { renderJobCard } from '../ui/job-card.js';
import { createSpeedGraph } from '../ui/speed-graph.js';

const IS_FIREFOX = typeof __IS_FIREFOX__ !== 'undefined'
  ? __IS_FIREFOX__
  : (typeof chrome !== 'undefined' && typeof chrome.offscreen === 'undefined');

if (IS_FIREFOX) {
  initEngineHostBridge({ hostKind: 'manager' });
}

const els = {
  enginePill: document.getElementById('mgr-engine-pill'),
  queueCount: document.getElementById('mgr-queue-count'),
  queue: document.getElementById('mgr-queue'),
  history: document.getElementById('mgr-history'),
  clearDone: document.getElementById('mgr-clear-done'),
  clearHistory: document.getElementById('mgr-clear-history'),
  pauseAllBtn: document.getElementById('mgr-pause-all'),
  resumeAllToolbarBtn: document.getElementById('mgr-resume-all-btn'),
  recoveryBanner: document.getElementById('mgr-recovery-banner'),
  recoveryText: document.getElementById('mgr-recovery-text'),
  resumeAll: document.getElementById('mgr-resume-all'),
  dismissRecovery: document.getElementById('mgr-dismiss-recovery'),
  incognitoWarn: document.getElementById('mgr-incognito-warn'),
  globalLimit: document.getElementById('mgr-global-limit'),
  maxParallel: document.getElementById('mgr-max-parallel'),
  globalThreads: document.getElementById('mgr-global-threads'),
  autoResume: document.getElementById('mgr-auto-resume'),
  globalSpeed: document.getElementById('mgr-global-speed'),
  globalGraphCanvas: document.getElementById('mgr-global-graph')
};

/** @type {any[]} */
let latestJobs = [];
/** @type {Map<string, Array<{ t: number, bps: number }>>} */
const liveSpeedByJob = new Map();
/** @type {Array<{ t: number, bps: number }>} */
let liveGlobalSpeed = [];
/** @type {ReturnType<typeof createSpeedGraph> | null} */
let globalGraph = null;
/** @type {Set<string>} */
const editingJobIds = new Set();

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

const BUILD_STAMP = typeof __BUILD_STAMP__ !== 'undefined' ? String(__BUILD_STAMP__) : '';

/**
 * @param {any} status
 * @param {{ workerAlive?: boolean, workerError?: string } | null} [hostState]
 */
function renderEngine(status, hostState = null) {
  // Stamp proves the temporary add-on actually reloaded (e.g. "03-09 13:30").
  const stamp = BUILD_STAMP ? ` · ${BUILD_STAMP.slice(5, 16).replace('T', ' ')}` : '';
  if (status?.connected) {
    const extras = [status.ytDlp ? `yt-dlp ${status.ytDlp}` : 'yt-dlp', status.aria2c ? 'aria2c' : null].filter(Boolean).join(' · ');
    els.enginePill.textContent = `Native · ${extras}${stamp}`;
    els.enginePill.className = 'h-8 px-3 rounded bg-raised border border-positive/25 text-[12px] text-positive font-mono inline-flex items-center leading-none';
  } else {
    const engineBit = hostState?.workerError
      ? 'engine error'
      : hostState?.workerAlive
        ? 'engine ready'
        : 'engine loading';
    els.enginePill.textContent = `Browser · ${engineBit}${stamp}`;
    els.enginePill.className = hostState?.workerError
      ? 'h-8 px-3 rounded bg-raised border border-negative/30 text-[12px] text-negative font-mono inline-flex items-center leading-none'
      : hostState?.workerAlive
        ? 'h-8 px-3 rounded bg-raised border border-positive/25 text-[12px] text-positive font-mono inline-flex items-center leading-none'
        : 'h-8 px-3 rounded bg-raised border border-line text-[12px] text-ink-secondary font-mono inline-flex items-center leading-none';
    els.enginePill.title = hostState?.workerError || 'Durable OPFS download engine';
  }
}

/**
 * @param {any} banner
 */
function renderRecoveryBanner(banner) {
  if (!els.recoveryBanner || !els.recoveryText) return;
  if (!banner || banner.dismissed || (banner.recoveredCount <= 0 && banner.missingFinalCount <= 0 && banner.needsRefreshCount <= 0)) {
    els.recoveryBanner.classList.add('hidden');
    els.recoveryBanner.classList.remove('flex');
    return;
  }
  const parts = [];
  if (banner.recoveredCount > 0) {
    parts.push(`Recovered ${banner.recoveredCount} download${banner.recoveredCount === 1 ? '' : 's'} — resume to continue from the last durable chunk`);
  }
  if (banner.needsRefreshCount > 0) parts.push(`${banner.needsRefreshCount} need a fresh URL`);
  if (banner.missingFinalCount > 0) {
    parts.push(`${banner.missingFinalCount} completed file${banner.missingFinalCount === 1 ? '' : 's'} missing from disk`);
  }
  els.recoveryText.textContent = `${parts.join('. ')}.`;
  els.recoveryBanner.classList.remove('hidden');
  els.recoveryBanner.classList.add('flex');
}

/**
 * @param {any} job
 * @param {import('../ui/job-card.js').JobCardAction} action
 * @param {number} [value]
 */
async function handleJobAction(action, job, value) {
  switch (action) {
    case 'pause':
      await sendMsg({ action: 'PAUSE_JOB', jobId: job.id });
      break;
    case 'resume':
      await sendMsg({ action: 'RESUME_JOB', jobId: job.id });
      break;
    case 'refresh':
      await sendMsg({ action: 'REFRESH_JOB', jobId: job.id });
      break;
    case 'restart':
      await sendMsg({ action: 'REFRESH_JOB', jobId: job.id, acceptRestart: true });
      break;
    case 'retry':
      await sendMsg({ action: 'RETRY_JOB', jobId: job.id });
      break;
    case 'cancel':
      await sendMsg({ action: 'CANCEL_JOB', jobId: job.id });
      break;
    case 'open':
      await sendMsg({ action: 'OPEN_DOWNLOAD', filePath: job.filePath, downloadId: job.downloadId });
      break;
    case 'show':
      await sendMsg({ action: 'SHOW_DOWNLOAD', filePath: job.filePath, downloadId: job.downloadId });
      break;
    case 'speed':
      await sendMsg({ action: 'SET_SPEED_LIMIT', jobId: job.id, bytesPerSec: value || 0 });
      break;
    case 'connections':
      await sendMsg({ action: 'SET_JOB_CONNECTIONS', jobId: job.id, connections: value || 4 });
      break;
    case 'priority':
      await sendMsg({ action: 'SET_JOB_PRIORITY', jobId: job.id, priority: value || 'normal' });
      break;
    case 'rename':
      await sendMsg({ action: 'RENAME_JOB', jobId: job.id, filename: String(value || '') });
      break;
    case 'copy_error':
      break;
    default:
      break;
  }
}

function isUserInteractingWithQueueInput() {
  if (editingJobIds.size > 0) return true;
  const activeEl = document.activeElement;
  if (!activeEl || !els.queue) return false;
  return els.queue.contains(activeEl) && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'SELECT');
}

function renderQueue(jobs, forceRender = false) {
  const ordered = sortJobsByQueuePriority(jobs || []);
  latestJobs = ordered;

  const active = ordered.filter((j) =>
    j.status === 'downloading' ||
    j.status === 'muxing' ||
    j.status === 'queued' ||
    j.status === 'paused' ||
    j.status === 'waiting' ||
    j.status === 'waiting_network' ||
    j.status === 'needs_refresh'
  ).length;
  els.queueCount.textContent = `${active} active · ${ordered.length} total`;
  document.title = active > 0 ? `(${active}) Dloader — Download Manager` : 'Dloader — Download Manager';

  // Live speed samples for graphs (always update even while editing a job input)
  const now = Date.now();
  let globalBps = 0;
  for (const job of ordered) {
    if (job.status === 'downloading' && job.speedBps > 0) {
      globalBps += job.speedBps;
      const ring = liveSpeedByJob.get(job.id) || [];
      liveSpeedByJob.set(job.id, pushSpeedSample(ring, { t: now, bps: job.speedBps }, LIVE_RING_CAPACITY));
    }
  }
  liveGlobalSpeed = pushSpeedSample(liveGlobalSpeed, { t: now, bps: globalBps }, LIVE_RING_CAPACITY);
  if (els.globalSpeed) els.globalSpeed.textContent = formatSpeed(globalBps) || '0 B/s';
  if (globalGraph) {
    const hist = liveGlobalSpeed.length > 1 ? liveGlobalSpeed : [];
    globalGraph.draw(hist);
  }

  // Never clobber focus/typed text while user is editing an input inside a job card
  if (!forceRender && isUserInteractingWithQueueInput()) {
    return;
  }

  els.queue.replaceChildren();

  if (ordered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'bg-surface border border-line rounded-lg py-10 flex flex-col items-center justify-center gap-3 text-center';
    const img = document.createElement('img');
    img.src = 'images/mascot-ready.png';
    img.alt = '';
    img.className = 'w-24 h-24 object-contain';
    const msg = document.createElement('p');
    msg.className = 'text-[13px] font-medium text-ink';
    msg.textContent = 'No active downloads';
    empty.append(img, msg);
    els.queue.appendChild(empty);
    return;
  }

  for (const job of ordered) {
    const card = renderJobCard(job, {
      mode: 'full',
      liveSpeedSamples: liveSpeedByJob.get(job.id) || job.speedHistory || [],
      onEditStateChange: (jobId, editing) => {
        if (editing) editingJobIds.add(jobId);
        else {
          editingJobIds.delete(jobId);
          listJobs().then((j) => renderQueue(j, true)).catch(() => {});
        }
      },
      onAction: (action, j, value) => {
        handleJobAction(action, j, value).catch(() => {});
      }
    });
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
    left.className = 'min-w-0 flex-1 flex items-center gap-3';
    if (item.thumbnail) {
      const thumbBox = document.createElement('div');
      thumbBox.className = 'w-14 h-9 rounded bg-raised border border-line overflow-hidden shrink-0 flex items-center justify-center';
      const img = document.createElement('img');
      img.src = item.thumbnail;
      img.referrerPolicy = 'no-referrer';
      img.alt = '';
      img.className = 'w-full h-full object-cover';
      img.addEventListener('error', () => thumbBox.remove(), { once: true });
      thumbBox.appendChild(img);
      left.appendChild(thumbBox);
    }
    const textCol = document.createElement('div');
    textCol.className = 'min-w-0 flex-1';
    const name = document.createElement('p');
    name.className = 'text-[13px] font-medium text-ink leading-none truncate';
    name.textContent = item.filename;
    const meta = document.createElement('p');
    meta.className = 'mt-1.5 text-[11px] font-mono leading-none tabular-nums text-ink-muted';
    meta.textContent = [item.quality, formatBytes(item.sizeBytes), item.host].filter(Boolean).join(' · ');
    textCol.append(name, meta);
    left.appendChild(textCol);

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
  if (variant === 'primary') b.className = 'dl-btn dl-btn-md dl-btn-primary';
  else if (variant === 'danger') b.className = 'dl-btn dl-btn-md dl-btn-danger';
  else b.className = 'dl-btn dl-btn-md dl-btn-secondary';
  const lbl = document.createElement('span');
  lbl.className = 'dl-btn-label';
  lbl.textContent = text;
  b.appendChild(lbl);
  b.addEventListener('click', onClick);
  return b;
}

/**
 * @param {any} settings
 * @param {Array<{ t: number, bps: number }>} [globalHist]
 */
function applySettingsControls(settings, globalHist) {
  if (els.globalLimit) {
    els.globalLimit.value = settings.speedLimitBps > 0
      ? String(Math.round(settings.speedLimitBps / 1024))
      : '0';
  }
  if (els.maxParallel) {
    els.maxParallel.value = String(settings.maxParallelDownloads || DEFAULT_SETTINGS.maxParallelDownloads);
  }
  if (els.globalThreads) els.globalThreads.value = String(settings.threads || 4);
  if (els.autoResume) els.autoResume.checked = Boolean(settings.auto_resume_recovered);
  if (globalHist?.length && liveGlobalSpeed.length < 2) {
    liveGlobalSpeed = [...globalHist];
    globalGraph?.draw(liveGlobalSpeed);
  }
}

async function refresh() {
  const [sess, loc, jobs, ping, bannerResp] = await Promise.all([
    chrome.storage.session.get([STORAGE_KEYS.NATIVE_STATUS, STORAGE_KEYS.ENGINE_HOST_STATE]),
    chrome.storage.local.get([
      STORAGE_KEYS.HISTORY,
      STORAGE_KEYS.SETTINGS,
      STORAGE_KEYS.RECOVERY_BANNER,
      STORAGE_KEYS.GLOBAL_SPEED_HISTORY
    ]),
    listJobs(),
    sendMsg({ action: 'PING_NATIVE' }),
    sendMsg({ action: 'GET_RECOVERY_BANNER' })
  ]);
  const settings = { ...DEFAULT_SETTINGS, ...(loc[STORAGE_KEYS.SETTINGS] || {}) };
  applyTheme(settings.themeMode);
  applySettingsControls(settings, loc[STORAGE_KEYS.GLOBAL_SPEED_HISTORY] || []);
  renderEngine(
    ping?.nativeStatus || sess[STORAGE_KEYS.NATIVE_STATUS],
    sess[STORAGE_KEYS.ENGINE_HOST_STATE] || null
  );
  renderQueue(jobs);
  renderHistory(loc[STORAGE_KEYS.HISTORY] || []);
  renderRecoveryBanner(bannerResp?.banner || loc[STORAGE_KEYS.RECOVERY_BANNER] || null);

  if (els.incognitoWarn) {
    const incognito = Boolean(chrome.extension?.inIncognitoContext);
    els.incognitoWarn.classList.toggle('hidden', !incognito);
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session') {
    if (changes[STORAGE_KEYS.NATIVE_STATUS] || changes[STORAGE_KEYS.ENGINE_HOST_STATE]) {
      chrome.storage.session
        .get([STORAGE_KEYS.NATIVE_STATUS, STORAGE_KEYS.ENGINE_HOST_STATE])
        .then((sess) => {
          renderEngine(sess[STORAGE_KEYS.NATIVE_STATUS], sess[STORAGE_KEYS.ENGINE_HOST_STATE] || null);
        })
        .catch(() => {});
    }
  } else if (area === 'local') {
    if (isJobStorageChange(changes, area)) {
      listJobs().then(renderQueue).catch(() => {});
    }
    if (changes[STORAGE_KEYS.HISTORY]) renderHistory(changes[STORAGE_KEYS.HISTORY].newValue || []);
    if (changes[STORAGE_KEYS.SETTINGS]) {
      const s = { ...DEFAULT_SETTINGS, ...(changes[STORAGE_KEYS.SETTINGS].newValue || {}) };
      applyTheme(s.themeMode);
      applySettingsControls(s);
    }
    if (changes[STORAGE_KEYS.RECOVERY_BANNER]) {
      renderRecoveryBanner(changes[STORAGE_KEYS.RECOVERY_BANNER].newValue || null);
    }
  }
});

els.clearDone.addEventListener('click', () => sendMsg({ action: 'CLEAR_COMPLETED_QUEUE' }));
els.clearHistory.addEventListener('click', () => sendMsg({ action: 'CLEAR_HISTORY' }));
els.pauseAllBtn?.addEventListener('click', () => {
  sendMsg({ action: 'PAUSE_ALL_JOBS' }).then(() => refresh());
});
els.resumeAllToolbarBtn?.addEventListener('click', () => {
  sendMsg({ action: 'RESUME_ALL_JOBS' }).then(() => refresh());
});
els.resumeAll?.addEventListener('click', () => {
  sendMsg({ action: 'RESUME_ALL_RECOVERED' }).then(() => refresh());
});
els.dismissRecovery?.addEventListener('click', () => {
  sendMsg({ action: 'DISMISS_RECOVERY_BANNER' }).then(() => {
    if (els.recoveryBanner) {
      els.recoveryBanner.classList.add('hidden');
      els.recoveryBanner.classList.remove('flex');
    }
  });
});

els.globalLimit?.addEventListener('change', () => {
  const kb = Math.max(0, Number(els.globalLimit.value) || 0);
  sendMsg({ action: 'SET_SPEED_LIMIT', bytesPerSec: kb * 1024 });
});
els.maxParallel?.addEventListener('change', () => {
  const n = Math.max(1, Math.min(10, Number(els.maxParallel.value) || 2));
  sendMsg({ action: 'SET_MAX_PARALLEL', maxParallelDownloads: n });
});
els.globalThreads?.addEventListener('change', () => {
  sendMsg({ action: 'SAVE_SETTINGS', patch: { threads: Number(els.globalThreads.value) || 4 } });
});
els.autoResume?.addEventListener('change', () => {
  sendMsg({ action: 'SAVE_SETTINGS', patch: { auto_resume_recovered: Boolean(els.autoResume.checked) } });
});

window.addEventListener('beforeunload', (ev) => {
  const active = latestJobs.some(
    (j) => j.status === 'downloading' || j.status === 'muxing' || j.status === 'waiting' || j.status === 'waiting_network'
  );
  if (!active) return;
  ev.preventDefault();
  ev.returnValue = '';
});

// Keyboard: focus queue cards with Tab (native); shortcuts for Resume all
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'r' && (ev.metaKey || ev.ctrlKey) && ev.shiftKey) {
    ev.preventDefault();
    sendMsg({ action: 'RESUME_ALL_RECOVERED' });
  }
});

document.addEventListener('DOMContentLoaded', () => {
  if (els.globalGraphCanvas) {
    globalGraph = createSpeedGraph({
      canvas: /** @type {HTMLCanvasElement} */ (els.globalGraphCanvas),
      height: 56,
      ariaLabel: 'Global download speed graph'
    });
  }
  refresh();
});
