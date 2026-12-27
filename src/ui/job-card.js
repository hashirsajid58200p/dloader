// @ts-check
// Shared download job card for Manager (full) and Popup (compact).
// Always a view of chrome.storage job fields (which mirror the journal via progress sync).

import { formatBytes, formatEta, formatSpeed } from '../shared/schema.js';
import { describeJobError, formatErrorDetails, shortErrorLabel } from '../shared/error-actions.js';
import { createChunkBar } from './chunk-bar.js';
import { createSpeedGraph } from './speed-graph.js';

/**
 * @typedef {'pause' | 'resume' | 'refresh' | 'restart' | 'retry' | 'cancel' | 'open' | 'show' | 'speed' | 'connections' | 'priority' | 'rename' | 'copy_error'} JobCardAction
 */

/**
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function copyTextToClipboard(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

/**
 * @param {any} job
 * @param {{
 *   mode?: 'full' | 'compact',
 *   onAction?: (action: JobCardAction, job: any, value?: any) => void,
 *   liveSpeedSamples?: Array<{ t: number, bps: number }>,
 *   onEditStateChange?: (jobId: string, editing: boolean) => void
 * }} [opts]
 * @returns {HTMLElement}
 */
export function renderJobCard(job, opts = {}) {
  const mode = opts.mode || 'full';
  const isDone = job.status === 'completed';
  const isNeedsRefresh = job.status === 'needs_refresh' || job.state === 'needs_refresh';
  const isErr = job.status === 'error' && !isNeedsRefresh;
  const isMux = job.status === 'muxing';
  const isQueued = job.status === 'queued';
  const isPaused = job.status === 'paused';
  const isWaiting = job.status === 'waiting' || job.status === 'waiting_network';
  const isDownloading = job.status === 'downloading';
  const pct = Math.max(0, Math.min(100, Math.round(job.progress || 0)));
  const errInfo = (isErr || isNeedsRefresh)
    ? describeJobError(job.errorCode, job.error || '')
    : null;
  const thumbUrl = job.thumbnail || job.media?.thumbnail || '';
  const priority = String(job.priority || 'normal');

  const card = document.createElement('div');
  card.className = mode === 'full'
    ? 'bg-surface border border-line rounded-lg p-4 flex flex-col gap-3'
    : 'bg-surface border border-line rounded-lg p-3 flex flex-col gap-3 shrink-0';
  card.dataset.jobId = job.id || '';

  // ----- Header (Thumbnail + Title/Badges + Actions) -----
  const top = document.createElement('div');
  top.className = 'flex items-center justify-between gap-3';

  const leftHead = document.createElement('div');
  leftHead.className = 'min-w-0 flex-1 flex items-center gap-3';

  if (mode === 'full') {
    const thumbBox = document.createElement('div');
    thumbBox.className = 'w-16 h-10 rounded bg-raised border border-line overflow-hidden shrink-0 flex items-center justify-center';
    if (thumbUrl) {
      const img = document.createElement('img');
      img.src = thumbUrl;
      img.referrerPolicy = 'no-referrer';
      img.alt = '';
      img.className = 'w-full h-full object-cover';
      img.addEventListener('error', () => {
        img.remove();
        thumbBox.appendChild(badgeIcon('icon-[lucide--film] w-4 h-4 text-ink-muted'));
      }, { once: true });
      thumbBox.appendChild(img);
    } else {
      thumbBox.appendChild(badgeIcon('icon-[lucide--film] w-4 h-4 text-ink-muted'));
    }
    leftHead.appendChild(thumbBox);
  }

  const titleWrap = document.createElement('div');
  titleWrap.className = 'min-w-0 flex-1 flex items-center gap-2 flex-wrap';

  if (isDone) {
    titleWrap.appendChild(badgeIcon('icon-[lucide--check-circle-2] w-4 h-4 text-positive shrink-0'));
  }
  if (job.incognito) titleWrap.appendChild(textBadge('Incognito', 'gold'));
  if (isQueued) titleWrap.appendChild(textBadge('Queued', 'gold'));
  if (priority === 'high' && !isDone) titleWrap.appendChild(textBadge('High', 'positive'));
  if (priority === 'low' && !isDone) titleWrap.appendChild(textBadge('Low', 'muted'));
  if (job.recovered && isPaused) titleWrap.appendChild(textBadge('Recovered', 'gold'));
  if (job.resumable === false && !isDone) titleWrap.appendChild(textBadge('Not resumable', 'muted'));
  if (job.resumable === true && mode === 'full' && !isDone) titleWrap.appendChild(textBadge('Resumable', 'positive'));

  const title = document.createElement('p');
  title.className = mode === 'full'
    ? 'text-[13px] font-medium text-ink leading-none truncate'
    : 'text-[12px] font-medium text-ink leading-none truncate';
  title.title = job.filename || '';
  title.textContent = job.filename || 'Download';
  titleWrap.appendChild(title);
  leftHead.appendChild(titleWrap);

  const actions = document.createElement('div');
  actions.className = 'flex items-center gap-2 shrink-0 flex-wrap justify-end';

  if (!isDone && !isErr) {
    const pctEl = document.createElement('span');
    const tone = (isMux || isWaiting || isNeedsRefresh || isQueued) ? 'text-gold' : (isPaused ? 'text-ink-muted' : 'text-accent');
    pctEl.className = `${mode === 'full' ? 'text-[13px]' : 'text-[12px]'} font-mono font-semibold leading-none tabular-nums mr-1 ${tone}`;
    pctEl.textContent = `${pct}%`;
    actions.appendChild(pctEl);
  }

  /**
   * @param {JobCardAction} action
   * @param {any} [value]
   */
  const fire = (action, value) => {
    opts.onAction?.(action, job, value);
  };

  if (isDone && (job.filePath || job.downloadId)) {
    actions.appendChild(btn('Open', () => fire('open'), 'primary', mode));
    if (mode === 'full') actions.appendChild(btn('Show in folder', () => fire('show'), 'secondary', mode));
  } else if (isNeedsRefresh) {
    if (job.restartRequired || job.errorCode === 'validator_changed') {
      actions.appendChild(btn('Restart', () => fire('restart'), 'primary', mode));
    } else {
      actions.appendChild(btn('Refresh URL', () => fire('refresh'), 'primary', mode));
    }
    actions.appendChild(btn('Retry', () => fire('retry'), 'secondary', mode));
  } else if (isErr) {
    const primary = errInfo?.primary || 'retry';
    if (primary === 'refresh') actions.appendChild(btn('Refresh', () => fire('refresh'), 'primary', mode));
    else if (primary === 'resume') actions.appendChild(btn('Resume', () => fire('resume'), 'primary', mode));
    else actions.appendChild(btn('Retry', () => fire('retry'), 'primary', mode));
    if (primary !== 'retry') actions.appendChild(btn('Retry', () => fire('retry'), 'secondary', mode));
  } else if (isDownloading) {
    actions.appendChild(btn('Pause', () => fire('pause'), 'secondary', mode));
  } else if (isQueued) {
    actions.appendChild(btn('Pause', () => fire('pause'), 'secondary', mode));
  } else if (isPaused || isWaiting) {
    actions.appendChild(btn('Resume', () => fire('resume'), 'primary', mode));
  }

  if (isErr || isNeedsRefresh) {
    const copyBtn = btn('Copy error', async () => {
      const details = formatErrorDetails(job);
      await copyTextToClipboard(details);
      fire('copy_error', details);
      const lbl = copyBtn.querySelector('.dl-btn-label');
      if (lbl) {
        lbl.textContent = 'Copied!';
        setTimeout(() => { lbl.textContent = 'Copy error'; }, 1600);
      }
    }, 'secondary', mode);
    copyBtn.dataset.action = 'copy_error';
    actions.appendChild(copyBtn);
  }

  actions.appendChild(btn(isDone || isErr || isNeedsRefresh ? 'Remove' : 'Cancel', () => fire('cancel'), 'danger', mode));
  top.append(leftHead, actions);
  card.appendChild(top);

  // ----- Progress -----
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
    return card;
  }

  if (mode === 'full' && (job.chunkMap || job.segmentsTotal > 0)) {
    card.appendChild(createChunkBar(job.chunkMap || '', {
      maxBars: 160,
      ariaLabel: `Chunks ${job.segmentsDone || 0}/${job.segmentsTotal || 0}`
    }));
  } else {
    const track = document.createElement('div');
    track.className = 'dl-track';
    const fill = document.createElement('div');
    const stateCls = (isErr || isNeedsRefresh)
      ? 'is-error'
      : ((isWaiting || isQueued) ? 'is-waiting' : (isPaused ? 'is-paused' : (isMux ? 'is-muxing' : 'is-active')));
    fill.className = `dl-fill ${stateCls}`;
    fill.style.width = `${Math.max(3, pct)}%`;
    track.appendChild(fill);
    card.appendChild(track);
  }

  // ----- Telemetry -----
  const foot = document.createElement('div');
  foot.className = 'flex items-center justify-between gap-3 text-[12px] font-mono leading-none tabular-nums';
  const leftStat = document.createElement('span');
  const rightStat = document.createElement('span');
  rightStat.className = 'text-ink-secondary shrink-0';

  if (isNeedsRefresh || isErr) {
    leftStat.className = isNeedsRefresh ? 'text-gold font-sans' : 'text-negative font-sans';
    leftStat.textContent = mode === 'full'
      ? (errInfo ? `${errInfo.title}: ${errInfo.reason}` : (job.error || 'Failed'))
      : shortErrorLabel(job.errorCode, job.error || '');
    rightStat.textContent = job.errorCode || (isNeedsRefresh ? 'needs_refresh' : '');
  } else if (isQueued) {
    leftStat.className = 'text-gold';
    leftStat.textContent = job.error || sizeLine(job) || 'Queued — waiting for parallel slot';
    rightStat.textContent = `Priority: ${priority}`;
  } else if (isWaiting) {
    leftStat.className = 'text-gold';
    leftStat.textContent = 'Waiting for internet — will auto-resume';
  } else if (isMux) {
    leftStat.className = 'text-gold';
    leftStat.textContent = 'Verifying / assembling / handoff';
  } else if (isPaused) {
    leftStat.className = 'text-ink-muted';
    leftStat.textContent = job.error || sizeLine(job) || 'Paused — saved on disk';
    rightStat.textContent = job.recovered ? 'Recovered' : 'Paused';
  } else {
    leftStat.className = 'text-ink-muted';
    leftStat.textContent = sizeLine(job) || job.error || 'Starting…';
    const rightParts = [];
    if (job.speedBps > 0) rightParts.push(formatSpeed(job.speedBps));
    if (job.eta > 0) rightParts.push(`${formatEta(job.eta)} left`);
    rightStat.textContent = rightParts.join(' · ');
  }
  foot.append(leftStat, rightStat);
  card.appendChild(foot);

  if (mode === 'full' && errInfo && (isErr || isNeedsRefresh)) {
    const hint = document.createElement('p');
    hint.className = 'text-[12px] text-ink-secondary font-sans leading-snug';
    hint.textContent = `Suggested: ${errInfo.action}`;
    card.appendChild(hint);
  }

  // ----- Full controls: priority, connections, speed limit, rename before saving, graph -----
  if (mode === 'full' && !isDone) {
    const meta = document.createElement('div');
    meta.className = 'flex flex-wrap items-center gap-3 text-[11px] font-mono text-ink-muted';

    // Priority selector
    const prioWrap = document.createElement('label');
    prioWrap.className = 'inline-flex items-center gap-1.5';
    prioWrap.textContent = 'Priority';
    const prioSelect = document.createElement('select');
    prioSelect.className = 'h-7 min-w-[86px] bg-raised border border-line rounded py-0 pl-2 pr-7 text-[11px] text-ink';
    prioSelect.setAttribute('aria-label', 'Queue priority');
    prioSelect.dataset.control = 'priority';
    for (const opt of [
      { value: 'high', label: 'High' },
      { value: 'normal', label: 'Normal' },
      { value: 'low', label: 'Low' }
    ]) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      if (priority === opt.value) o.selected = true;
      prioSelect.appendChild(o);
    }
    prioSelect.addEventListener('change', () => {
      fire('priority', prioSelect.value);
    });
    prioWrap.appendChild(prioSelect);
    meta.appendChild(prioWrap);

    const conn = document.createElement('label');
    conn.className = 'inline-flex items-center gap-1.5';
    conn.textContent = 'Conn';
    const connInput = document.createElement('input');
    connInput.type = 'number';
    connInput.min = '1';
    connInput.max = '16';
    connInput.value = String(job.connections || job.threads || 4);
    connInput.className = 'h-7 w-12 bg-raised border border-line rounded px-1.5 text-[11px] text-ink tabular-nums';
    connInput.setAttribute('aria-label', 'Connection count');
    connInput.dataset.control = 'connections';
    connInput.addEventListener('change', () => {
      const n = Math.max(1, Math.min(16, Number(connInput.value) || 4));
      fire('connections', n);
    });
    conn.appendChild(connInput);
    meta.appendChild(conn);

    const lim = document.createElement('label');
    lim.className = 'inline-flex items-center gap-1.5';
    lim.textContent = 'Limit KB/s';
    const limInput = document.createElement('input');
    limInput.type = 'number';
    limInput.min = '0';
    limInput.step = '64';
    limInput.placeholder = '0=∞';
    limInput.value = job.speedLimitBps > 0 ? String(Math.round(job.speedLimitBps / 1024)) : '';
    limInput.className = 'h-7 w-16 bg-raised border border-line rounded px-1.5 text-[11px] text-ink tabular-nums';
    limInput.setAttribute('aria-label', 'Per-job speed limit in KB per second');
    limInput.dataset.control = 'speed';
    limInput.addEventListener('change', () => {
      const kb = Math.max(0, Number(limInput.value) || 0);
      fire('speed', kb * 1024);
    });
    lim.appendChild(limInput);
    meta.appendChild(lim);

    // Inline rename before saving
    const renameTrigger = document.createElement('button');
    renameTrigger.type = 'button';
    renameTrigger.className = 'dl-btn dl-btn-sm dl-btn-secondary';
    renameTrigger.dataset.action = 'rename';
    const renLbl = document.createElement('span');
    renLbl.className = 'dl-btn-label';
    renLbl.textContent = 'Rename';
    renameTrigger.appendChild(renLbl);
    meta.appendChild(renameTrigger);

    if (job.segmentsTotal > 0) {
      const segs = document.createElement('span');
      segs.textContent = `${job.segmentsDone || 0}/${job.segmentsTotal} chunks`;
      meta.appendChild(segs);
    }
    card.appendChild(meta);

    // Hidden inline rename editor row
    const renameRow = document.createElement('div');
    renameRow.className = 'hidden items-center gap-2';
    const renameInput = document.createElement('input');
    renameInput.type = 'text';
    renameInput.value = job.filename || '';
    renameInput.className = 'h-7 flex-1 min-w-0 bg-raised border border-line rounded px-2 text-[12px] text-ink font-mono';
    renameInput.setAttribute('aria-label', 'Rename file before saving');
    renameInput.dataset.control = 'rename_input';

    const saveRenameBtn = btn('Save name', () => {
      const next = renameInput.value.trim();
      opts.onEditStateChange?.(job.id, false);
      renameRow.classList.add('hidden');
      renameRow.classList.remove('flex');
      if (next && next !== job.filename) {
        fire('rename', next);
      }
    }, 'primary', 'compact');

    const cancelRenameBtn = btn('Cancel', () => {
      opts.onEditStateChange?.(job.id, false);
      renameRow.classList.add('hidden');
      renameRow.classList.remove('flex');
    }, 'secondary', 'compact');

    renameInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') saveRenameBtn.click();
      else if (ev.key === 'Escape') cancelRenameBtn.click();
    });

    renameTrigger.addEventListener('click', () => {
      renameInput.value = job.filename || '';
      renameRow.classList.remove('hidden');
      renameRow.classList.add('flex');
      opts.onEditStateChange?.(job.id, true);
      renameInput.focus();
      renameInput.select();
    });

    renameRow.append(renameInput, saveRenameBtn, cancelRenameBtn);
    card.appendChild(renameRow);

    const samples = opts.liveSpeedSamples?.length
      ? opts.liveSpeedSamples
      : (Array.isArray(job.speedHistory) ? job.speedHistory : []);
    if (samples.length > 0 || isDownloading) {
      const graphWrap = document.createElement('div');
      graphWrap.className = 'w-full';
      const { canvas, draw } = createSpeedGraph({
        width: 720,
        height: 52,
        className: 'dl-speed-graph w-full max-w-full',
        ariaLabel: `Speed graph for ${job.filename || 'download'}`
      });
      canvas.style.width = '100%';
      graphWrap.appendChild(canvas);
      // Defer draw until laid out
      requestAnimationFrame(() => draw(samples));
      card.appendChild(graphWrap);
    }
  }

  return card;
}

/**
 * @param {any} job
 */
function sizeLine(job) {
  const parts = [];
  if (job.downloadedBytes > 0 && job.totalBytes > 0) {
    parts.push(`${formatBytes(job.downloadedBytes)} / ${formatBytes(job.totalBytes)}`);
  } else if (job.downloadedBytes > 0) {
    parts.push(formatBytes(job.downloadedBytes));
  }
  if (job.segmentsTotal > 0) parts.push(`${job.segmentsDone || 0}/${job.segmentsTotal} chunks`);
  return parts.join(' · ');
}

/**
 * @param {string} cls
 */
function badgeIcon(cls) {
  const s = document.createElement('span');
  s.className = cls;
  s.setAttribute('aria-hidden', 'true');
  return s;
}

/**
 * @param {string} text
 * @param {'gold' | 'positive' | 'muted'} tone
 */
function textBadge(text, tone) {
  const b = document.createElement('span');
  const toneCls = tone === 'positive'
    ? 'text-positive border-positive/30'
    : tone === 'muted'
      ? 'text-ink-muted border-line'
      : 'text-gold border-gold/30';
  b.className = `text-[10px] uppercase tracking-wide border rounded px-1.5 py-0.5 shrink-0 ${toneCls}`;
  b.textContent = text;
  return b;
}

/**
 * @param {string} text
 * @param {() => void} onClick
 * @param {'primary' | 'secondary' | 'danger'} variant
 * @param {'full' | 'compact'} mode
 */
function btn(text, onClick, variant, mode) {
  const b = document.createElement('button');
  b.type = 'button';
  const size = mode === 'full' ? 'dl-btn-md' : 'dl-btn-sm';
  if (variant === 'primary') b.className = `dl-btn ${size} dl-btn-primary`;
  else if (variant === 'danger') b.className = `dl-btn ${size} dl-btn-danger`;
  else b.className = `dl-btn ${size} dl-btn-secondary`;
  const lbl = document.createElement('span');
  lbl.className = 'dl-btn-label';
  lbl.textContent = text;
  b.appendChild(lbl);
  b.addEventListener('click', onClick);
  return b;
}
