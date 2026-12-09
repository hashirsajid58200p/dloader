// @ts-check
// IDM-style segmented chunk progress bar (view of journal chunk states).

import { decodeChunkMap, downsampleChunkStates } from '../shared/speed-samples.js';

/**
 * @param {string | Array<'empty' | 'downloading' | 'done' | 'retrying' | 'failed'>} mapOrStates
 * @param {{ maxBars?: number, className?: string, ariaLabel?: string }} [opts]
 * @returns {HTMLElement}
 */
export function createChunkBar(mapOrStates, opts = {}) {
  const states = typeof mapOrStates === 'string'
    ? downsampleChunkStates(decodeChunkMap(mapOrStates), opts.maxBars || 160)
    : downsampleChunkStates(mapOrStates || [], opts.maxBars || 160);

  const wrap = document.createElement('div');
  wrap.className = opts.className || 'dl-chunk-bar';
  wrap.setAttribute('role', 'img');
  wrap.setAttribute(
    'aria-label',
    opts.ariaLabel || summarizeAria(states)
  );

  if (states.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'dl-chunk-seg is-empty';
    empty.style.flex = '1';
    wrap.appendChild(empty);
    return wrap;
  }

  for (const state of states) {
    const seg = document.createElement('div');
    seg.className = `dl-chunk-seg is-${state}`;
    seg.title = state;
    wrap.appendChild(seg);
  }
  return wrap;
}

/**
 * Replace children of an existing chunk bar in place (avoids layout thrash).
 * @param {HTMLElement} el
 * @param {string | Array<'empty' | 'downloading' | 'done' | 'retrying' | 'failed'>} mapOrStates
 * @param {{ maxBars?: number }} [opts]
 */
export function updateChunkBar(el, mapOrStates, opts = {}) {
  const next = createChunkBar(mapOrStates, { ...opts, className: el.className });
  el.replaceChildren(...next.childNodes);
  el.setAttribute('aria-label', next.getAttribute('aria-label') || '');
}

/**
 * @param {Array<string>} states
 */
function summarizeAria(states) {
  let done = 0;
  let active = 0;
  let failed = 0;
  for (const s of states) {
    if (s === 'done') done += 1;
    else if (s === 'downloading') active += 1;
    else if (s === 'failed' || s === 'retrying') failed += 1;
  }
  return `Chunk map: ${done} done, ${active} downloading, ${failed} failed or retrying, ${states.length} total`;
}
