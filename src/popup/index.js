// Dloader Popup UI Controller (Zero inline handlers, reactive chrome.storage updates)

import { STORAGE_KEYS } from '../shared/constants.js';
import {
  DEFAULT_SETTINGS,
  buildThumbnailOptions,
  formatBytes,
  formatDuration,
  formatEta,
  formatSpeed
} from '../shared/schema.js';
import { isJobStorageChange, listJobs } from '../shared/storage.js';

function createIconSpan(iconClass, sizeClass = 'w-3.5 h-3.5') {
  const s = document.createElement('span');
  s.className = `${iconClass} ${sizeClass}`;
  return s;
}

function createLabelSpan(text) {
  const s = document.createElement('span');
  s.className = 'dl-btn-label';
  s.textContent = text;
  return s;
}

let currentTabId = null;
let currentView = 'videos';
let lastMainTab = 'videos';
let state = {
  media: [],
  queue: [],
  history: [],
  settings: { ...DEFAULT_SETTINGS },
  nativeStatus: { connected: false }
};
const expandedMediaIds = new Set();
const collapsedCards = new Set();
const mediaActiveTab = new Map(); // media.id -> 'video' | 'audio' | 'subs'

// DOM elements
const els = {
  backBtn: document.getElementById('back-btn'),
  headerLogo: document.getElementById('header-logo'),
  headerTitle: document.getElementById('header-title'),
  rescanBtn: document.getElementById('rescan-btn'),
  settingsBtn: document.getElementById('settings-btn'),
  bottomNav: document.getElementById('bottom-nav'),
  queueBadge: document.getElementById('queue-badge'),
  toast: document.getElementById('toast'),

  views: {
    videos: document.getElementById('view-videos'),
    queue: document.getElementById('view-queue'),
    history: document.getElementById('view-history'),
    settings: document.getElementById('view-settings')
  },
  videosList: document.getElementById('videos-list'),
  queueToolbar: document.getElementById('queue-toolbar'),
  queueSummary: document.getElementById('queue-summary'),
  openManagerBtn: document.getElementById('open-manager-btn'),
  clearCompletedBtn: document.getElementById('clear-completed-btn'),
  queueList: document.getElementById('queue-list'),
  historyToolbar: document.getElementById('history-toolbar'),
  historySummary: document.getElementById('history-summary'),
  clearHistoryBtn: document.getElementById('clear-history-btn'),
  historyList: document.getElementById('history-list'),

  settingTheme: document.getElementById('setting-theme'),
  settingInline: document.getElementById('setting-inline'),
  settingSkipAds: document.getElementById('setting-skip-ads'),
  settingProxy: document.getElementById('setting-proxy'),
  settingEngineStatus: document.getElementById('setting-engine-status'),
  settingEngineCheck: document.getElementById('setting-engine-check'),
  settingMinSize: document.getElementById('setting-min-size'),
  settingShortcuts: document.getElementById('setting-shortcuts'),
  settingClearHistory: document.getElementById('setting-clear-history')
};

let toastTimer = null;
function showToast(text) {
  els.toast.textContent = text;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 1800);
}

function sendMsg(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (resp) => {
      if (chrome.runtime.lastError) {
        resolve(null);
      } else {
        resolve(resp);
      }
    });
  });
}

function applyTheme(mode) {
  const root = document.documentElement;
  if (mode === 'light') {
    root.classList.remove('dark');
    root.classList.add('light');
  } else {
    root.classList.remove('light');
    root.classList.add('dark');
  }
}

function switchView(view) {
  currentView = view;
  const isSettings = view === 'settings';
  if (!isSettings) lastMainTab = view;

  for (const [key, node] of Object.entries(els.views)) {
    if (key === view) {
      node.classList.remove('hidden');
      node.classList.add('flex');
    } else {
      node.classList.add('hidden');
      node.classList.remove('flex');
    }
  }

  els.backBtn.classList.toggle('hidden', !isSettings);
  els.backBtn.classList.toggle('flex', isSettings);
  els.headerLogo.classList.toggle('hidden', isSettings);
  els.rescanBtn.classList.toggle('hidden', isSettings);
  els.settingsBtn.classList.toggle('hidden', isSettings);
  els.headerTitle.textContent = isSettings ? 'Settings' : 'Dloader';
  els.bottomNav.classList.toggle('hidden', isSettings);

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    const active = btn.dataset.tab === view;
    btn.classList.toggle('text-accent', active);
    btn.classList.toggle('text-ink-muted', !active);
  });
}

// ----- Render Videos Tab -----

function buildProtocolTag(protocol) {
  const map = {
    native: 'HD',
    hls: 'HLS',
    dash: 'DASH',
    split: 'HD',
    direct: 'MP4'
  };
  return map[protocol] || 'VIDEO';
}

function renderVideos() {
  const container = els.videosList;
  container.replaceChildren();

  if (!state.media || state.media.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'flex-1 flex flex-col items-center justify-center text-center px-6 py-8 gap-3';

    const img = document.createElement('img');
    img.src = 'images/mascot-empty.png';
    img.alt = 'Searching for videos';
    img.className = 'w-28 h-28 object-contain';

    const title = document.createElement('p');
    title.className = 'text-[14px] font-medium text-ink';
    title.textContent = 'No videos detected';

    const hint = document.createElement('p');
    hint.className = 'text-[12px] text-ink-muted max-w-[230px]';
    hint.textContent = 'Play a video on this page, then tap Rescan';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mt-1 dl-btn dl-btn-md dl-btn-primary';
    btn.append(createIconSpan('icon-[lucide--refresh-cw]'), createLabelSpan('Rescan page'));
    btn.addEventListener('click', handleRescan);

    empty.append(img, title, hint, btn);
    container.appendChild(empty);
    return;
  }

  for (let idx = 0; idx < state.media.length; idx++) {
    const media = state.media[idx];
    const card = document.createElement('article');
    card.className = 'bg-surface border border-line rounded-lg overflow-hidden shrink-0';

    // Auto-expand the primary card; secondary cards collapse cleanly until clicked
    const defaultCollapsed = state.media.length > 1 && idx > 0;
    const isCardCollapsed = collapsedCards.has(media.id) ? !defaultCollapsed : defaultCollapsed;

    // Top media header row (clickable to expand/collapse quality list)
    const head = document.createElement('div');
    head.className = 'p-3 flex items-center gap-3 cursor-pointer hover:bg-raised/60 transition-colors';
    head.addEventListener('click', () => {
      if (collapsedCards.has(media.id)) collapsedCards.delete(media.id);
      else collapsedCards.add(media.id);
      renderVideos();
    });

    // Thumbnail box
    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'w-[76px] h-[48px] rounded-[6px] bg-raised border border-line overflow-hidden shrink-0 relative flex items-center justify-center';

    if (media.thumbnail) {
      const thumbImg = document.createElement('img');
      thumbImg.src = media.thumbnail;
      thumbImg.referrerPolicy = 'no-referrer';
      thumbImg.alt = '';
      thumbImg.className = 'w-full h-full object-cover';
      thumbImg.addEventListener('error', () => {
        thumbImg.remove();
        const fallback = document.createElement('span');
        fallback.className = 'icon-[lucide--film] w-5 h-5 text-ink-muted';
        thumbWrap.appendChild(fallback);
      }, { once: true });
      thumbWrap.appendChild(thumbImg);
    } else {
      const icon = document.createElement('span');
      icon.className = 'icon-[lucide--film] w-5 h-5 text-ink-muted';
      thumbWrap.appendChild(icon);
    }

    if (media.duration > 0) {
      const dur = document.createElement('span');
      dur.className = 'absolute bottom-1 right-1 px-1 py-[1px] rounded bg-black/80 text-white text-[10px] font-mono tabular-nums';
      dur.textContent = formatDuration(media.duration);
      thumbWrap.appendChild(dur);
    }

    // Info column
    const info = document.createElement('div');
    info.className = 'flex-1 min-w-0';

    const titleEl = document.createElement('h3');
    titleEl.className = 'text-[13px] font-medium text-ink truncate';
    titleEl.title = media.title;
    titleEl.textContent = media.title;

    const metaRow = document.createElement('div');
    metaRow.className = 'mt-1 flex items-center gap-1.5 text-[11px] font-mono text-ink-muted tabular-nums truncate';

    let hostLabel = media.host || '';
    if (!hostLabel && media.sourceUrl) {
      try {
        hostLabel = new URL(media.sourceUrl).hostname.replace(/^www\./, '');
      } catch {
        hostLabel = '';
      }
    }
    const fmtCount = (media.formats || []).filter((f) => f.hasVideo !== false).length;
    const headMeta = [hostLabel || buildProtocolTag(media.protocol), fmtCount > 0 ? `${fmtCount} qualities` : null]
      .filter(Boolean)
      .join(' · ');
    metaRow.textContent = headMeta;
    info.append(titleEl, metaRow);

    const chevWrap = document.createElement('span');
    chevWrap.className = 'w-7 h-7 rounded bg-raised border border-line flex items-center justify-center text-ink-muted shrink-0';
    const chev = document.createElement('span');
    chev.className = isCardCollapsed
      ? 'icon-[lucide--chevron-down] w-3.5 h-3.5'
      : 'icon-[lucide--chevron-up] w-3.5 h-3.5';
    chevWrap.appendChild(chev);

    head.append(thumbWrap, info, chevWrap);
    card.appendChild(head);

    if (isCardCollapsed) {
      container.appendChild(card);
      continue;
    }

    // DRM blocked state with our worried mascot
    if (media.isDrm && (!media.formats || media.formats.length === 0)) {
      const drmBox = document.createElement('div');
      drmBox.className = 'px-3 pb-3 pt-1 border-t border-line flex items-center gap-3';

      const mImg = document.createElement('img');
      mImg.src = 'images/mascot-error.png';
      mImg.alt = 'Protected stream';
      mImg.className = 'w-11 h-11 object-contain shrink-0';

      const drmText = document.createElement('div');
      drmText.className = 'min-w-0';
      const p1 = document.createElement('p');
      p1.className = 'text-[12px] font-medium text-ink';
      p1.textContent = 'DRM protected';
      const p2 = document.createElement('p');
      p2.className = 'text-[11px] text-ink-muted';
      p2.textContent = 'Encrypted stream cannot be downloaded';
      drmText.append(p1, p2);

      drmBox.append(mImg, drmText);
      card.appendChild(drmBox);
      container.appendChild(card);
      continue;
    }

    // Segmented Video | Audio | Subs | Thumb tab bar + 1-click Best button
    const videoFormats = (media.formats || []).filter((f) => f.hasVideo !== false);
    const audioFormats = (media.formats || []).filter((f) => f.hasVideo === false);
    const subsList = Array.isArray(media.subtitles) ? media.subtitles : [];
    const thumbList = buildThumbnailOptions(media);

    let cardTab = mediaActiveTab.get(media.id) || (videoFormats.length > 0 ? 'video' : 'audio');
    if (cardTab === 'subs' && subsList.length === 0) cardTab = 'video';
    if (cardTab === 'thumb' && thumbList.length === 0) cardTab = 'video';
    if (cardTab === 'audio' && audioFormats.length === 0) cardTab = 'video';

    const tabBar = document.createElement('div');
    tabBar.className = 'h-11 px-3 border-t border-line bg-bg/60 flex items-center justify-between gap-2';

    const tabGroup = document.createElement('div');
    tabGroup.className = 'h-7 p-0.5 rounded bg-raised border border-line flex items-center gap-0.5';

    const tabDefs = [
      { id: 'video', label: 'Video', count: videoFormats.length },
      ...(audioFormats.length > 0 ? [{ id: 'audio', label: 'Audio', count: audioFormats.length }] : []),
      ...(subsList.length > 0 ? [{ id: 'subs', label: 'Subs', count: subsList.length }] : []),
      ...(thumbList.length > 0 ? [{ id: 'thumb', label: 'Thumb', count: thumbList.length }] : [])
    ];

    for (const t of tabDefs) {
      const tb = document.createElement('button');
      tb.type = 'button';
      const active = cardTab === t.id;
      tb.className = active
        ? 'h-full px-2 rounded-sm bg-surface border border-line-strong text-[11px] font-medium text-ink inline-flex items-center justify-center leading-none transition-colors'
        : 'h-full px-2 rounded-sm border border-transparent text-[11px] font-medium text-ink-muted hover:text-ink inline-flex items-center justify-center leading-none transition-colors';
      tb.textContent = t.label;
      tb.addEventListener('click', () => {
        mediaActiveTab.set(media.id, t.id);
        renderVideos();
      });
      tabGroup.appendChild(tb);
    }

    tabBar.appendChild(tabGroup);

    if (videoFormats.length > 0) {
      const bestBtn = document.createElement('button');
      bestBtn.type = 'button';
      bestBtn.className = 'dl-btn dl-btn-sm dl-btn-primary';
      bestBtn.append(
        createIconSpan('icon-[lucide--download]'),
        createLabelSpan(`Best ${videoFormats[0].label || 'MP4'}`)
      );
      bestBtn.addEventListener('click', async () => {
        bestBtn.disabled = true;
        const resp = await sendMsg({ action: 'START_DOWNLOAD', media, format: videoFormats[0] });
        bestBtn.disabled = false;
        if (resp?.success) {
          showToast(`Downloading ${videoFormats[0].label}`);
          switchView('queue');
          await refreshState();
        } else {
          showToast(resp?.error || 'Download failed');
        }
      });
      tabBar.appendChild(bestBtn);
    }

    card.appendChild(tabBar);

    // Format / Subtitle / Thumbnail rows for selected card tab
    const formatsWrap = document.createElement('div');
    formatsWrap.className = 'border-t border-line divide-y divide-line';

    if (cardTab === 'subs') {
      for (const sub of subsList) {
        const row = document.createElement('div');
        row.className = 'h-11 px-3 flex items-center justify-between gap-2 hover:bg-raised transition-colors';

        const left = document.createElement('div');
        left.className = 'flex items-center gap-2 min-w-0';
        const icon = document.createElement('span');
        icon.className = 'icon-[lucide--subtitles] w-3.5 h-3.5 text-ink-muted shrink-0';
        const lbl = document.createElement('span');
        lbl.className = 'text-[12px] font-medium text-ink leading-none truncate';
        lbl.textContent = sub.label || sub.lang || 'Subtitles';
        const extTag = document.createElement('span');
        extTag.className = 'text-[11px] font-mono text-ink-muted leading-none';
        extTag.textContent = sub.url.toLowerCase().includes('.srt') ? 'SRT' : 'VTT';
        left.append(icon, lbl, extTag);

        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.title = `Download ${sub.label || 'subtitles'}`;
        dlBtn.ariaLabel = dlBtn.title;
        dlBtn.className = 'dl-btn dl-btn-icon-sm dl-btn-primary';
        dlBtn.appendChild(createIconSpan('icon-[lucide--download]'));
        dlBtn.addEventListener('click', async () => {
          await sendMsg({ action: 'DOWNLOAD_SUBTITLE', title: media.title, subtitle: sub });
          showToast('Subtitle saved');
        });

        row.append(left, dlBtn);
        formatsWrap.appendChild(row);
      }
      card.appendChild(formatsWrap);
      container.appendChild(card);
      continue;
    }

    if (cardTab === 'thumb') {
      for (const thumb of thumbList) {
        const row = document.createElement('div');
        row.className = 'h-11 px-3 flex items-center justify-between gap-2 hover:bg-raised transition-colors';

        const left = document.createElement('div');
        left.className = 'flex items-center gap-2 min-w-0 flex-1';
        const icon = document.createElement('span');
        icon.className = 'icon-[lucide--image] w-3.5 h-3.5 text-ink-muted shrink-0';
        const lbl = document.createElement('span');
        lbl.className = 'text-[12px] font-medium text-ink leading-none whitespace-nowrap';
        lbl.textContent = thumb.label;
        const meta = document.createElement('span');
        meta.className = 'text-[11px] font-mono text-ink-muted leading-none truncate';
        meta.textContent = thumb.meta;
        left.append(icon, lbl, meta);

        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.title = `Download ${thumb.label} thumbnail`;
        dlBtn.ariaLabel = dlBtn.title;
        dlBtn.className = 'dl-btn dl-btn-icon-sm dl-btn-primary';
        dlBtn.appendChild(createIconSpan('icon-[lucide--download]'));
        dlBtn.addEventListener('click', async () => {
          const resp = await sendMsg({
            action: 'DOWNLOAD_THUMBNAIL',
            title: media.title,
            thumbnail: thumb,
            headers: media.headers || {}
          });
          showToast(resp?.success ? 'Thumbnail saved' : (resp?.error || 'Download failed'));
        });

        row.append(left, dlBtn);
        formatsWrap.appendChild(row);
      }
      card.appendChild(formatsWrap);
      container.appendChild(card);
      continue;
    }

    const activeList = cardTab === 'audio' ? audioFormats : videoFormats;
    const isExpanded = expandedMediaIds.has(`${media.id}_${cardTab}`);
    const maxVisible = isExpanded ? activeList.length : 5;
    const visibleFormats = activeList.slice(0, maxVisible);

    for (const fmt of visibleFormats) {
      const row = document.createElement('div');
      row.className = 'h-11 px-3 flex items-center justify-between gap-2 hover:bg-raised transition-colors';

      const left = document.createElement('div');
      left.className = 'flex items-center gap-2 min-w-0 flex-1 tabular-nums';

      const label = document.createElement('span');
      label.className = 'text-[12px] font-medium text-ink leading-none whitespace-nowrap w-[62px] shrink-0';
      label.textContent = fmt.label || 'Auto';

      const metaParts = [(fmt.ext || 'mp4').toUpperCase()];
      if (fmt.fps >= 50) metaParts.push(`${Math.round(fmt.fps)}fps`);
      const sizeStr = formatBytes(fmt.sizeBytes || fmt.estimatedBytes);
      if (sizeStr) metaParts.push(sizeStr);

      const metaText = document.createElement('span');
      metaText.className = 'text-[11px] text-ink-muted font-mono leading-none truncate';
      metaText.textContent = metaParts.join(' · ');

      left.append(label, metaText);

      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.title = `Download ${fmt.label || 'video'}`;
      dlBtn.ariaLabel = dlBtn.title;
      dlBtn.className = 'dl-btn dl-btn-icon-sm dl-btn-primary';
      dlBtn.appendChild(createIconSpan('icon-[lucide--download]'));
      dlBtn.addEventListener('click', async () => {
        dlBtn.disabled = true;
        const resp = await sendMsg({ action: 'START_DOWNLOAD', media, format: fmt });
        dlBtn.disabled = false;
        if (resp?.success) {
          showToast(`Downloading ${fmt.label}`);
          switchView('queue');
          await refreshState();
        } else {
          showToast(resp?.error || 'Download failed');
        }
      });

      row.append(left, dlBtn);
      formatsWrap.appendChild(row);
    }

    card.appendChild(formatsWrap);

    if (activeList.length > 5) {
      const expandKey = `${media.id}_${cardTab}`;
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'dl-btn w-full h-9 rounded-none border-0 border-t border-line text-[11px] text-ink-secondary hover:text-ink hover:bg-raised';
      if (isExpanded) {
        moreBtn.append(createLabelSpan('Show fewer'), createIconSpan('icon-[lucide--chevron-up]'));
      } else {
        moreBtn.append(createLabelSpan(`${activeList.length - 5} more`), createIconSpan('icon-[lucide--chevron-down]'));
      }
      moreBtn.addEventListener('click', () => {
        if (expandedMediaIds.has(expandKey)) expandedMediaIds.delete(expandKey);
        else expandedMediaIds.add(expandKey);
        renderVideos();
      });
      card.appendChild(moreBtn);
    }

    container.appendChild(card);
  }
}

// ----- Render Queue Tab -----

function renderQueue() {
  const container = els.queueList;
  container.replaceChildren();

  const jobs = state.queue || [];
  const activeCount = jobs.filter((j) => j.status === 'downloading' || j.status === 'muxing' || j.status === 'paused' || j.status === 'waiting').length;

  els.queueBadge.textContent = String(activeCount);
  els.queueBadge.classList.toggle('hidden', activeCount === 0);

  if (jobs.length === 0) {
    els.queueSummary.textContent = '0 active';
    els.clearCompletedBtn.classList.add('hidden');
    const empty = document.createElement('div');
    empty.className = 'flex-1 flex flex-col items-center justify-center text-center px-6 py-8 gap-3';

    const img = document.createElement('img');
    img.src = 'images/mascot-ready.png';
    img.alt = 'Queue ready';
    img.className = 'w-28 h-28 object-contain';

    const title = document.createElement('p');
    title.className = 'text-[14px] font-medium text-ink';
    title.textContent = 'Queue is empty';

    empty.append(img, title);
    container.appendChild(empty);
    return;
  }

  els.clearCompletedBtn.classList.toggle('hidden', !jobs.some((j) => j.status === 'completed' || j.status === 'error'));
  els.queueSummary.textContent = `${activeCount} active · ${jobs.length} total`;

  for (const job of jobs) {
    const isDone = job.status === 'completed';
    const isErr = job.status === 'error';
    const isMux = job.status === 'muxing';
    const isPaused = job.status === 'paused';
    const isWaiting = job.status === 'waiting';
    const pct = Math.max(0, Math.min(100, Math.round(job.progress || 0)));

    const card = document.createElement('div');
    card.className = 'bg-surface border border-line rounded-lg p-3 flex flex-col gap-3 shrink-0';

    // Top row: filename + percentage / status + flush-right controls
    const top = document.createElement('div');
    top.className = 'flex items-center justify-between gap-2';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'min-w-0 flex-1 flex items-center gap-1.5';

    if (isDone) {
      const okIcon = document.createElement('span');
      okIcon.className = 'icon-[lucide--check-circle-2] w-3.5 h-3.5 text-positive shrink-0';
      titleWrap.appendChild(okIcon);
    }

    const name = document.createElement('p');
    name.className = 'text-[12px] font-medium text-ink leading-none truncate';
    name.title = job.filename;
    name.textContent = job.filename;
    titleWrap.appendChild(name);

    const rightGroup = document.createElement('div');
    rightGroup.className = 'flex items-center gap-2 shrink-0';

    if (!isDone && !isErr) {
      const pctEl = document.createElement('span');
      const pctTone = (isMux || isWaiting) ? 'text-gold' : (isPaused ? 'text-ink-muted' : 'text-accent');
      pctEl.className = `text-[12px] font-mono font-semibold leading-none tabular-nums ${pctTone}`;
      pctEl.textContent = `${pct}%`;
      rightGroup.appendChild(pctEl);
    }

    const ctrl = document.createElement('div');
    ctrl.className = 'flex items-center gap-1.5 shrink-0';

    if (job.status === 'downloading') {
      ctrl.appendChild(iconButton('pause', 'Pause', async () => {
        await sendMsg({ action: 'PAUSE_JOB', jobId: job.id });
      }));
    } else if (isPaused || isWaiting) {
      ctrl.appendChild(iconButton('play', 'Resume', async () => {
        await sendMsg({ action: 'RESUME_JOB', jobId: job.id });
      }, 'primary'));
    } else if (isErr) {
      ctrl.appendChild(iconButton('rotate-cw', 'Resume / Retry', async () => {
        await sendMsg({ action: 'RETRY_JOB', jobId: job.id });
      }, 'primary'));
    } else if (isDone && (job.filePath || job.downloadId)) {
      ctrl.appendChild(iconButton('folder-open', 'Show in folder', async () => {
        await sendMsg({ action: 'SHOW_DOWNLOAD', filePath: job.filePath, downloadId: job.downloadId });
      }));
    }

    ctrl.appendChild(iconButton('x', isDone ? 'Remove' : 'Cancel', async () => {
      await sendMsg({ action: 'CANCEL_JOB', jobId: job.id });
    }));

    rightGroup.appendChild(ctrl);
    top.append(titleWrap, rightGroup);
    card.appendChild(top);

    if (isDone) {
      const meta = document.createElement('div');
      meta.className = 'flex items-center justify-between text-[11px] font-mono leading-none tabular-nums text-ink-muted';
      const leftMeta = document.createElement('span');
      leftMeta.className = 'text-positive';
      leftMeta.textContent = ['Saved', formatBytes(job.totalBytes)].filter(Boolean).join(' · ');
      const rightMeta = document.createElement('span');
      rightMeta.textContent = job.engine === 'native' ? 'Native' : 'Browser';
      meta.append(leftMeta, rightMeta);
      card.appendChild(meta);
    } else {
      // Precision recessed progress meter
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

      // Clean 2-column telemetry strip
      const foot = document.createElement('div');
      foot.className = 'flex items-center justify-between gap-2 text-[11px] font-mono leading-none tabular-nums';

      const leftStat = document.createElement('span');
      const rightStat = document.createElement('span');
      rightStat.className = 'text-ink-muted shrink-0';

      if (isErr) {
        leftStat.className = 'text-negative truncate font-sans';
        leftStat.textContent = job.error || 'Download failed';
      } else if (isWaiting) {
        leftStat.className = 'text-gold truncate';
        leftStat.textContent = 'Waiting for internet…';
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
          : 'Paused';
        rightStat.textContent = 'Paused';
      } else {
        leftStat.className = 'text-ink-muted truncate';
        if (job.downloadedBytes > 0 && job.totalBytes > 0) {
          leftStat.textContent = `${formatBytes(job.downloadedBytes)} / ${formatBytes(job.totalBytes)}`;
        } else if (job.segmentsTotal > 0) {
          leftStat.textContent = `${job.segmentsDone}/${job.segmentsTotal} chunks`;
        } else if (job.downloadedBytes > 0) {
          leftStat.textContent = formatBytes(job.downloadedBytes);
        } else {
          leftStat.textContent = 'Starting…';
        }

        const rightParts = [];
        if (job.speedBps > 0) rightParts.push(formatSpeed(job.speedBps));
        if (job.eta > 0) rightParts.push(`${formatEta(job.eta)} left`);
        if (rightParts.length > 0) {
          rightStat.className = 'text-ink-secondary shrink-0';
          rightStat.textContent = rightParts.join(' · ');
        }
      }

      foot.append(leftStat, rightStat);
      card.appendChild(foot);
    }

    container.appendChild(card);
  }
}

// ----- Render History Tab -----

function renderHistory() {
  const container = els.historyList;
  container.replaceChildren();

  const items = state.history || [];
  if (items.length === 0) {
    els.historyToolbar.classList.add('hidden');
    const empty = document.createElement('div');
    empty.className = 'flex-1 flex flex-col items-center justify-center text-center px-6 py-8 gap-2';

    const icon = document.createElement('span');
    icon.className = 'icon-[lucide--history] w-8 h-8 text-ink-muted';

    const title = document.createElement('p');
    title.className = 'text-[13px] font-medium text-ink-secondary';
    title.textContent = 'No downloads yet';

    empty.append(icon, title);
    container.appendChild(empty);
    return;
  }

  els.historyToolbar.classList.remove('hidden');
  els.historySummary.textContent = `${items.length} saved`;

  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'bg-surface border border-line rounded-lg p-3 flex items-center justify-between gap-3 shrink-0';

    const left = document.createElement('div');
    left.className = 'min-w-0 flex-1';

    const name = document.createElement('p');
    name.className = 'text-[12px] font-medium text-ink truncate';
    name.title = item.filename;
    name.textContent = item.filename;

    const meta = document.createElement('p');
    meta.className = 'mt-0.5 text-[11px] font-mono tabular-nums text-ink-muted truncate';
    meta.textContent = [item.quality, formatBytes(item.sizeBytes), item.host].filter(Boolean).join(' · ');

    left.append(name, meta);

    const actions = document.createElement('div');
    actions.className = 'flex items-center gap-1 shrink-0';

    if (item.filePath || item.downloadId) {
      actions.appendChild(iconButton('play', 'Open file', () => sendMsg({ action: 'OPEN_DOWNLOAD', filePath: item.filePath, downloadId: item.downloadId })));
      actions.appendChild(iconButton('folder-open', 'Show in folder', () => sendMsg({ action: 'SHOW_DOWNLOAD', filePath: item.filePath, downloadId: item.downloadId })));
    }

    row.append(left, actions);
    container.appendChild(row);
  }
}

const ICON_CLASS = {
  pause: 'icon-[lucide--pause]',
  play: 'icon-[lucide--play]',
  'rotate-cw': 'icon-[lucide--rotate-cw]',
  'folder-open': 'icon-[lucide--folder-open]',
  x: 'icon-[lucide--x]'
};

function iconButton(iconName, label, onClick, variant = 'neutral') {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.title = label;
  btn.ariaLabel = label;
  btn.className = variant === 'primary'
    ? 'dl-btn dl-btn-icon-sm dl-btn-primary'
    : 'dl-btn dl-btn-icon-sm dl-btn-muted';
  const span = document.createElement('span');
  span.className = `${ICON_CLASS[iconName] || ''} w-3.5 h-3.5`;
  btn.appendChild(span);
  btn.addEventListener('click', onClick);
  return btn;
}

// ----- Settings sync -----

function renderSettings() {
  const s = state.settings || DEFAULT_SETTINGS;
  applyTheme(s.themeMode);
  els.settingTheme.setAttribute('aria-checked', String(s.themeMode !== 'light'));
  els.settingInline.setAttribute('aria-checked', String(s.inlineButton !== false));
  if (els.settingSkipAds) {
    els.settingSkipAds.setAttribute('aria-checked', String(s.skipAdVideos !== false));
  }
  if (els.settingProxy && document.activeElement !== els.settingProxy) {
    els.settingProxy.value = s.proxyUrl || '';
  }
  els.settingMinSize.value = String(s.minSizeBytes || DEFAULT_SETTINGS.minSizeBytes);

  document.querySelectorAll('.thread-opt').forEach((btn) => {
    const selected = Number(btn.dataset.threads) === Number(s.threads || 8);
    btn.classList.toggle('bg-surface', selected);
    btn.classList.toggle('border', selected);
    btn.classList.toggle('border-line-strong', selected);
    btn.classList.toggle('text-ink', selected);
    btn.classList.toggle('font-medium', selected);
    btn.classList.toggle('text-ink-muted', !selected);
  });

  if (els.settingEngineStatus) {
    const ns = state.nativeStatus;
    if (ns?.connected) {
      els.settingEngineStatus.textContent = `Native · ${ns.ytDlp || 'yt-dlp'}`;
      els.settingEngineStatus.className = 'text-[11px] font-mono text-positive';
    } else {
      els.settingEngineStatus.textContent = 'Browser Mode';
      els.settingEngineStatus.className = 'text-[11px] font-mono text-ink-muted';
    }
  }
}

async function updateSetting(patch) {
  const resp = await sendMsg({ action: 'SAVE_SETTINGS', patch });
  if (resp?.settings) {
    state.settings = resp.settings;
    renderSettings();
  }
}

// ----- Data loading & live updates -----

async function refreshState() {
  if (currentTabId == null) return;
  const resp = await sendMsg({ action: 'GET_TAB_STATE', tabId: currentTabId });
  if (!resp) return;
  state.media = resp.media || [];
  state.queue = resp.queue || [];
  state.history = resp.history || [];
  state.settings = resp.settings || DEFAULT_SETTINGS;
  state.nativeStatus = resp.nativeStatus || state.nativeStatus;
  renderSettings();
  renderVideos();
  renderQueue();
  renderHistory();
}

async function handleRescan() {
  if (currentTabId == null) return;
  const icon = els.rescanBtn.querySelector('span');
  if (icon) icon.classList.add('animate-spin');
  await sendMsg({ action: 'RESCAN_TAB', tabId: currentTabId });
  await new Promise((r) => setTimeout(r, 350));
  await refreshState();
  if (icon) icon.classList.remove('animate-spin');
  showToast(state.media.length > 0 ? `${state.media.length} video${state.media.length > 1 ? 's' : ''} found` : 'No videos found');
}

function wireEvents() {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.tab));
  });

  els.rescanBtn.addEventListener('click', handleRescan);

  els.settingsBtn.addEventListener('click', () => {
    switchView(currentView === 'settings' ? lastMainTab : 'settings');
  });

  els.backBtn.addEventListener('click', () => switchView(lastMainTab));

  els.openManagerBtn?.addEventListener('click', () => {
    sendMsg({ action: 'OPEN_MANAGER' });
  });

  els.settingEngineCheck?.addEventListener('click', async () => {
    const resp = await sendMsg({ action: 'PING_NATIVE' });
    if (resp?.nativeStatus) {
      state.nativeStatus = resp.nativeStatus;
      renderSettings();
      showToast(resp.nativeStatus.connected ? 'Native engine connected' : 'Companion not installed');
    }
  });

  els.clearCompletedBtn.addEventListener('click', async () => {
    await sendMsg({ action: 'CLEAR_COMPLETED_QUEUE' });
    await refreshState();
  });

  els.clearHistoryBtn.addEventListener('click', async () => {
    await sendMsg({ action: 'CLEAR_HISTORY' });
    await refreshState();
    showToast('History cleared');
  });

  els.settingTheme.addEventListener('click', () => {
    const next = state.settings.themeMode === 'light' ? 'dark' : 'light';
    updateSetting({ themeMode: next });
  });

  els.settingInline.addEventListener('click', () => {
    updateSetting({ inlineButton: !state.settings.inlineButton });
  });

  if (els.settingSkipAds) {
    els.settingSkipAds.addEventListener('click', () => {
      updateSetting({ skipAdVideos: state.settings.skipAdVideos === false });
    });
  }

  if (els.settingProxy) {
    const saveProxy = () => {
      const val = els.settingProxy.value.trim();
      if (val !== (state.settings.proxyUrl || '')) {
        updateSetting({ proxyUrl: val });
        showToast(val ? 'Proxy saved' : 'Proxy cleared');
      }
    };
    els.settingProxy.addEventListener('blur', saveProxy);
    els.settingProxy.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        els.settingProxy.blur();
      }
    });
  }

  document.querySelectorAll('.thread-opt').forEach((btn) => {
    btn.addEventListener('click', () => {
      updateSetting({ threads: Number(btn.dataset.threads) });
    });
  });

  els.settingMinSize.addEventListener('change', () => {
    updateSetting({ minSizeBytes: Number(els.settingMinSize.value) });
  });

  els.settingShortcuts.addEventListener('click', () => {
    if (navigator.userAgent.includes('Firefox')) {
      showToast('Set shortcuts in about:addons');
    } else {
      chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
    }
  });

  els.settingClearHistory.addEventListener('click', async () => {
    await sendMsg({ action: 'CLEAR_HISTORY' });
    await refreshState();
    showToast('History cleared');
  });

  // Live reactive updates from background service worker
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session') {
      if (currentTabId != null && changes[`${STORAGE_KEYS.TAB_MEDIA_PREFIX}${currentTabId}`]) {
        state.media = changes[`${STORAGE_KEYS.TAB_MEDIA_PREFIX}${currentTabId}`].newValue || [];
        renderVideos();
      }
    } else if (area === 'local') {
      if (isJobStorageChange(changes, area)) {
        listJobs().then((jobs) => {
          state.queue = jobs;
          renderQueue();
        }).catch(() => {});
      }
      if (changes[STORAGE_KEYS.HISTORY]) {
        state.history = changes[STORAGE_KEYS.HISTORY].newValue || [];
        renderHistory();
      }
      if (changes[STORAGE_KEYS.SETTINGS]) {
        state.settings = { ...DEFAULT_SETTINGS, ...(changes[STORAGE_KEYS.SETTINGS].newValue || {}) };
        renderSettings();
      }
    }
  });
}

async function init() {
  wireEvents();
  switchView('videos');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTabId = tab?.id ?? null;
  await refreshState();
  if (currentTabId != null && state.media.length === 0) {
    await sendMsg({ action: 'RESCAN_TAB', tabId: currentTabId });
    setTimeout(refreshState, 300);
  }
}

document.addEventListener('DOMContentLoaded', init);
