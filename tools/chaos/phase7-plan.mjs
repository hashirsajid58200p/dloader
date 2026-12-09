// @ts-check
/**
 * Phase 7 chaos matrix planners: full sparse matrix + seeded randomized runs per fault class.
 */

/** @typedef {'chromium' | 'firefox'} BrowserName */
/** @typedef {'direct' | 'direct-large' | 'hls' | 'hls-aes' | 'hls-fmp4' | 'hls-byterange' | 'dash-template' | 'split'} DownloadType */

export const PHASE7_FAULTS = Object.freeze([
  'none',
  'sigkill',
  'close',
  'window-close',
  'host-respawn',
  'offline',
  'proxy-kill',
  'drop',
  'stall',
  'slow',
  'throttle',
  'http-503',
  'expire',
  'etag-change',
  'no-range',
  'disk-quota'
]);

/** Major fault classes for randomized ≥100-run proof. */
export const FAULT_CLASSES = Object.freeze({
  crash: ['sigkill', 'close', 'window-close', 'host-respawn'],
  network: ['offline', 'proxy-kill', 'drop'],
  server: ['stall', 'slow', 'throttle', 'http-503', 'expire', 'etag-change'],
  constraint: ['no-range', 'disk-quota']
});

export const PHASE7_TYPES = Object.freeze([
  'direct',
  'direct-large',
  'hls',
  'hls-aes',
  'dash-template',
  'split'
]);

/**
 * Mulberry32 seeded PRNG → [0, 1).
 * @param {number} seed
 */
export function createRng(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @template T
 * @param {T[]} arr
 * @param {() => number} rng
 * @returns {T}
 */
export function pick(arr, rng) {
  return arr[Math.floor(rng() * arr.length) % arr.length];
}

/**
 * Bytes for a download type given CLI size knobs.
 * @param {DownloadType | string} downloadType
 * @param {{ sizeMb: number, largeSizeMb: number }} sizes
 */
export function bytesForType(downloadType, sizes) {
  if (downloadType === 'direct-large') {
    return Math.round(sizes.largeSizeMb * 1024 * 1024);
  }
  if (downloadType === 'direct' || downloadType === 'split') {
    return Math.round(sizes.sizeMb * 1024 * 1024);
  }
  // Segment types stay modest so matrix throughput stays practical
  return Math.round(Math.min(sizes.sizeMb, 4) * 1024 * 1024);
}

/**
 * Full Phase 7 sparse matrix: every fault × representative types × both browsers,
 * plus an explicit large-file direct lane for crash/network/server faults.
 * @param {{
 *   browsers: BrowserName[],
 *   sizeMb: number,
 *   largeSizeMb: number
 * }} opts
 * @returns {Array<{ browserName: BrowserName, downloadType: string, fault: string, bytes: number, faultClass?: string }>}
 */
export function buildPhase7Matrix(opts) {
  const { browsers, sizeMb, largeSizeMb } = opts;
  /** @type {Array<{ browserName: BrowserName, downloadType: string, fault: string, bytes: number, faultClass?: string }>} */
  const plan = [];

  const smallDirectFaults = PHASE7_FAULTS;
  const segmentFaults = [
    'none', 'sigkill', 'close', 'offline', 'proxy-kill', 'drop', 'stall', 'slow', 'throttle', 'host-respawn', 'window-close'
  ];
  const splitFaults = ['none', 'sigkill', 'close', 'drop', 'offline', 'host-respawn'];
  const largeFaults = ['none', 'sigkill', 'close', 'drop', 'stall', 'offline', 'proxy-kill'];

  for (const browserName of browsers) {
    for (const fault of smallDirectFaults) {
      plan.push({
        browserName,
        downloadType: 'direct',
        fault,
        bytes: bytesForType('direct', { sizeMb, largeSizeMb }),
        faultClass: classOf(fault)
      });
    }
    for (const fault of largeFaults) {
      plan.push({
        browserName,
        downloadType: 'direct-large',
        fault,
        bytes: bytesForType('direct-large', { sizeMb, largeSizeMb }),
        faultClass: classOf(fault)
      });
    }
    for (const type of /** @type {const} */ (['hls', 'hls-aes', 'dash-template'])) {
      for (const fault of segmentFaults) {
        plan.push({
          browserName,
          downloadType: type,
          fault,
          bytes: bytesForType(type, { sizeMb, largeSizeMb }),
          faultClass: classOf(fault)
        });
      }
    }
    for (const fault of splitFaults) {
      plan.push({
        browserName,
        downloadType: 'split',
        fault,
        bytes: bytesForType('split', { sizeMb, largeSizeMb }),
        faultClass: classOf(fault)
      });
    }
  }
  return plan;
}

/**
 * Seeded randomized plan: `runsPerClass` samples per major fault class.
 * @param {{
 *   browsers: BrowserName[],
 *   sizeMb: number,
 *   largeSizeMb: number,
 *   runsPerClass: number,
 *   seed: number
 * }} opts
 */
export function buildRandomizedPlan(opts) {
  const { browsers, sizeMb, largeSizeMb, runsPerClass, seed } = opts;
  const rng = createRng(seed);
  /** @type {Array<{ browserName: BrowserName, downloadType: string, fault: string, bytes: number, faultClass: string, runIndex: number }>} */
  const plan = [];

  const typePool = /** @type {DownloadType[]} */ ([
    'direct',
    'direct',
    'direct-large',
    'hls',
    'hls-aes',
    'dash-template',
    'split'
  ]);

  for (const [faultClass, faults] of Object.entries(FAULT_CLASSES)) {
    for (let i = 1; i <= runsPerClass; i++) {
      const fault = pick(faults, rng);
      let downloadType = pick(typePool, rng);
      // disk-quota / no-range / etag / expire are direct-only semantics
      if (fault === 'disk-quota' || fault === 'no-range' || fault === 'etag-change' || fault === 'expire' || fault === 'http-503') {
        downloadType = rng() < 0.15 ? 'direct-large' : 'direct';
      }
      plan.push({
        browserName: pick(browsers, rng),
        downloadType,
        fault,
        bytes: bytesForType(downloadType, { sizeMb, largeSizeMb }),
        faultClass,
        runIndex: i
      });
    }
  }
  return plan;
}

/** @param {string} fault */
export function classOf(fault) {
  for (const [name, faults] of Object.entries(FAULT_CLASSES)) {
    if (faults.includes(fault)) return name;
  }
  return fault === 'none' ? 'baseline' : 'other';
}
