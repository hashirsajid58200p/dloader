// @ts-check
// Speed sample ring buffers for live graphs + persisted downsampled history.
// Live UI samples at ~1 Hz; disk keeps ~1 point / 5s so graphs survive restart.

export const LIVE_SAMPLE_INTERVAL_MS = 1000;
export const PERSIST_SAMPLE_INTERVAL_MS = 5000;
export const LIVE_RING_CAPACITY = 120; // 2 minutes at 1 Hz
export const PERSIST_RING_CAPACITY = 120; // 10 minutes at 1/5 Hz

/**
 * @typedef {{ t: number, bps: number }} SpeedSample
 */

/**
 * Append a sample to a ring buffer (mutates and returns the same array).
 * @param {SpeedSample[]} ring
 * @param {SpeedSample} sample
 * @param {number} capacity
 * @returns {SpeedSample[]}
 */
export function pushSpeedSample(ring, sample, capacity = LIVE_RING_CAPACITY) {
  const arr = Array.isArray(ring) ? ring : [];
  arr.push({ t: sample.t, bps: Math.max(0, Number(sample.bps) || 0) });
  while (arr.length > capacity) arr.shift();
  return arr;
}

/**
 * Merge a live reading into persisted history at most once per PERSIST_SAMPLE_INTERVAL_MS.
 * Averages bps since the last persisted point when multiple live ticks arrive.
 * @param {SpeedSample[]} persisted
 * @param {number} now
 * @param {number} bps
 * @param {{ lastPersistAt?: number, sumBps?: number, count?: number }} acc
 * @returns {{ history: SpeedSample[], acc: { lastPersistAt: number, sumBps: number, count: number }, didPersist: boolean }}
 */
export function accumulatePersistedSample(persisted, now, bps, acc = {}) {
  const lastPersistAt = Number(acc.lastPersistAt) || 0;
  let sumBps = Number(acc.sumBps) || 0;
  let count = Number(acc.count) || 0;
  sumBps += Math.max(0, Number(bps) || 0);
  count += 1;

  if (!lastPersistAt || now - lastPersistAt >= PERSIST_SAMPLE_INTERVAL_MS) {
    const avg = count > 0 ? Math.round(sumBps / count) : 0;
    const history = pushSpeedSample(
      Array.isArray(persisted) ? [...persisted] : [],
      { t: now, bps: avg },
      PERSIST_RING_CAPACITY
    );
    return {
      history,
      acc: { lastPersistAt: now, sumBps: 0, count: 0 },
      didPersist: true
    };
  }
  return {
    history: Array.isArray(persisted) ? persisted : [],
    acc: { lastPersistAt, sumBps, count },
    didPersist: false
  };
}

/**
 * Encode chunk states into a compact string for chrome.storage (view of the journal).
 * d=done p=pending a=downloading f=failed u=unverified
 * @param {Array<{ state?: string }>} chunks
 * @returns {string}
 */
export function encodeChunkMap(chunks) {
  if (!Array.isArray(chunks) || chunks.length === 0) return '';
  let out = '';
  for (const c of chunks) {
    switch (c?.state) {
      case 'done':
        out += 'd';
        break;
      case 'downloading':
        out += 'a';
        break;
      case 'failed':
        out += 'f';
        break;
      case 'unverified':
        out += 'u';
        break;
      default:
        out += 'p';
    }
  }
  return out;
}

/**
 * @param {string} map
 * @returns {Array<'empty' | 'downloading' | 'done' | 'retrying' | 'failed'>}
 */
export function decodeChunkMap(map) {
  const raw = String(map || '');
  /** @type {Array<'empty' | 'downloading' | 'done' | 'retrying' | 'failed'>} */
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === 'd') out.push('done');
    else if (ch === 'a') out.push('downloading');
    else if (ch === 'f') out.push('failed');
    else if (ch === 'u') out.push('retrying');
    else out.push('empty');
  }
  return out;
}

/**
 * Collapse a long chunk map into at most `maxBars` visual slots (IDM-style overview).
 * @param {Array<'empty' | 'downloading' | 'done' | 'retrying' | 'failed'>} states
 * @param {number} [maxBars]
 * @returns {Array<'empty' | 'downloading' | 'done' | 'retrying' | 'failed'>}
 */
export function downsampleChunkStates(states, maxBars = 160) {
  if (!Array.isArray(states) || states.length <= maxBars) return states || [];
  /** @type {Array<'empty' | 'downloading' | 'done' | 'retrying' | 'failed'>} */
  const out = [];
  const bucket = states.length / maxBars;
  for (let i = 0; i < maxBars; i++) {
    const start = Math.floor(i * bucket);
    const end = Math.floor((i + 1) * bucket);
    let worst = /** @type {'empty' | 'downloading' | 'done' | 'retrying' | 'failed'} */ ('empty');
    let allDone = true;
    for (let j = start; j < end; j++) {
      const s = states[j] || 'empty';
      if (s !== 'done') allDone = false;
      if (s === 'failed') worst = 'failed';
      else if (s === 'downloading' && worst !== 'failed') worst = 'downloading';
      else if (s === 'retrying' && worst !== 'failed' && worst !== 'downloading') worst = 'retrying';
      else if (s === 'empty' && worst === 'empty') worst = 'empty';
    }
    out.push(allDone ? 'done' : worst);
  }
  return out;
}
