// @ts-check
// Deterministic queue priority & parallel download limit scheduler.
// Pure functions so both background coordinator and recovery pass share one source of truth.

/** @typedef {'high' | 'normal' | 'low'} JobPriority */

const PRIORITY_SCORE = Object.freeze({
  high: 3,
  normal: 2,
  low: 1
});

const ACTIVE_SLOT_STATUSES = new Set(['downloading', 'muxing']);

/**
 * @param {unknown} raw
 * @returns {JobPriority}
 */
export function normalizePriority(raw) {
  const s = String(raw || '').toLowerCase().trim();
  if (s === 'high' || s === 'low') return s;
  return 'normal';
}

/**
 * @param {unknown} priority
 * @returns {number}
 */
export function priorityScore(priority) {
  return PRIORITY_SCORE[normalizePriority(priority)] || 2;
}

/**
 * @param {any} job
 * @returns {boolean}
 */
export function isActiveSlotJob(job) {
  return Boolean(job && job.engine !== 'native' && ACTIVE_SLOT_STATUSES.has(String(job.status || '')));
}

/**
 * Compare two unfinished jobs in priority order (higher priority first, then lower queueOrder, then older createdAt).
 * @param {any} a
 * @param {any} b
 * @returns {number}
 */
export function compareQueueJobs(a, b) {
  const pa = priorityScore(a?.priority);
  const pb = priorityScore(b?.priority);
  if (pa !== pb) return pb - pa;
  const oa = Number.isFinite(Number(a?.queueOrder)) ? Number(a.queueOrder) : Number.MAX_SAFE_INTEGER;
  const ob = Number.isFinite(Number(b?.queueOrder)) ? Number(b.queueOrder) : Number.MAX_SAFE_INTEGER;
  if (oa !== ob) return oa - ob;
  return (Number(a?.createdAt) || 0) - (Number(b?.createdAt) || 0);
}

/**
 * Sort full job list for Manager & Queue UI:
 * unfinished jobs sorted by priority (`high > normal > low`, then queueOrder), completed jobs last (newest first).
 * @param {any[]} jobs
 * @returns {any[]}
 */
export function sortJobsByQueuePriority(jobs) {
  const list = Array.isArray(jobs) ? [...jobs] : [];
  const unfinished = [];
  const completed = [];
  for (const j of list) {
    if (j?.status === 'completed' || j?.state === 'done') completed.push(j);
    else unfinished.push(j);
  }
  unfinished.sort(compareQueueJobs);
  completed.sort((a, b) => (Number(b?.completedAt || b?.createdAt) || 0) - (Number(a?.completedAt || a?.createdAt) || 0));
  return [...unfinished, ...completed];
}

/**
 * Count browser-engine jobs currently consuming a parallel download slot.
 * @param {any[]} jobs
 * @returns {number}
 */
export function countActiveBrowserJobs(jobs) {
  return (Array.isArray(jobs) ? jobs : []).filter(isActiveSlotJob).length;
}

/**
 * Select highest-priority `'queued'` browser jobs eligible to start right now without exceeding `maxParallel`.
 * @param {any[]} jobs
 * @param {number} maxParallel
 * @returns {any[]}
 */
export function selectJobsToStart(jobs, maxParallel) {
  const limit = Math.max(1, Math.min(10, Math.round(Number(maxParallel) || 2)));
  const active = countActiveBrowserJobs(jobs);
  const available = Math.max(0, limit - active);
  if (available <= 0) return [];

  const queued = (Array.isArray(jobs) ? jobs : [])
    .filter((j) => j && j.engine !== 'native' && j.status === 'queued' && j.userPaused !== true)
    .sort(compareQueueJobs);

  return queued.slice(0, available);
}

/**
 * When `maxParallel` is reduced below the current active count, select the lowest-priority
 * downloading jobs to demote cleanly back to `'queued'`.
 * @param {any[]} jobs
 * @param {number} maxParallel
 * @returns {any[]}
 */
export function selectJobsToDemote(jobs, maxParallel) {
  const limit = Math.max(1, Math.min(10, Math.round(Number(maxParallel) || 2)));
  const active = (Array.isArray(jobs) ? jobs : []).filter(isActiveSlotJob);
  const excess = active.length - limit;
  if (excess <= 0) return [];

  // Only demote actively downloading jobs (never interrupt a job already assembling/muxing at 95%+)
  const demotable = active
    .filter((j) => j.status === 'downloading')
    .sort((a, b) => compareQueueJobs(b, a)); // lowest priority / newest first

  return demotable.slice(0, excess);
}
