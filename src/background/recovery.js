// @ts-check
// Startup / host-respawn recovery pass:
// - verifyTail unfinished durable jobs
// - normalize in-flight states to paused (or waiting_network)
// - detect final_file_missing for completed jobs
// - surface a recovery banner for the UI

import { STORAGE_KEYS } from '../shared/constants.js';
import { ERROR_CODES } from '../shared/errors.js';
import { JOB_STATES, canTransition } from '../engine/state-machine.js';
import { compareQueueJobs } from './queue-scheduler.js';

/** In-flight UI / journal states that must be normalized after a crash. */
const ORPHAN_STATUSES = new Set([
  'downloading',
  'muxing',
  'waiting',
  'waiting_network',
  'verifying',
  'assembling',
  'handoff',
  'queued'
]);

const ORPHAN_STATES = new Set([
  JOB_STATES.DOWNLOADING,
  JOB_STATES.WAITING_NETWORK,
  JOB_STATES.VERIFYING,
  JOB_STATES.ASSEMBLING,
  JOB_STATES.HANDOFF,
  JOB_STATES.QUEUED
]);

/**
 * @typedef {Object} RecoveryBanner
 * @property {number} recoveredCount
 * @property {number} missingFinalCount
 * @property {number} needsRefreshCount
 * @property {string[]} recoveredJobIds
 * @property {string[]} missingFinalJobIds
 * @property {string} reason
 * @property {number} at
 * @property {boolean} dismissed
 */

/**
 * @typedef {Object} RecoveryPassResult
 * @property {number} recoveredCount
 * @property {number} missingFinalCount
 * @property {number} needsRefreshCount
 * @property {string[]} recoveredJobIds
 * @property {string[]} missingFinalJobIds
 * @property {boolean} hasUnfinishedWorkerJobs
 * @property {RecoveryBanner | null} banner
 */

/**
 * @typedef {Object} RecoveryDeps
 * @property {() => Promise<any[]>} listJobs
 * @property {(jobId: string, patch: Record<string, any>) => Promise<any>} updateJob
 * @property {() => Promise<any>} getHostHeartbeatState
 * @property {(state: any) => boolean} isHeartbeatFresh
 * @property {(jobId: string) => Promise<{ ok?: boolean, verified?: number, invalidated?: number, error?: string } | null>} [verifyTailJob]
 * @property {(downloadId: number) => Promise<{ exists: boolean, complete: boolean, fileSize: number } | null>} [lookupDownload]
 * @property {(jobId: string) => Promise<void>} [clearHeaderRules]
 * @property {(job: any) => Promise<void>} [addHistoryEntry]
 * @property {(banner: RecoveryBanner | null) => Promise<void>} [saveBanner]
 * @property {() => Promise<{ auto_resume_recovered?: boolean, maxParallelDownloads?: number }>} [getSettings]
 * @property {(jobId: string) => Promise<void>} [autoResumeJob]
 * @property {Set<string>} [excludeJobIds]
 */

/**
 * Run the full recovery pass. Safe to call on every startup / install / host respawn.
 * @param {string} reason
 * @param {RecoveryDeps} deps
 * @returns {Promise<RecoveryPassResult>}
 */
export async function runRecoveryPass(reason, deps) {
  const jobs = await deps.listJobs();
  const hostState = await deps.getHostHeartbeatState();
  const liveWorkerJobs = new Set(
    deps.isHeartbeatFresh(hostState) ? (hostState?.activeJobIds || []) : []
  );

  /** @type {string[]} */
  const recoveredJobIds = [];
  /** @type {string[]} */
  const missingFinalJobIds = [];
  let needsRefreshCount = 0;
  let hasUnfinishedWorkerJobs = false;

  for (const job of jobs) {
    if (deps.excludeJobIds && deps.excludeJobIds.has(job.id)) {
      if (job.engine === 'browser') hasUnfinishedWorkerJobs = true;
      continue;
    }
    const status = String(job.status || '');
    const state = String(job.state || '');

    // ----- Completed jobs: confirm final file still exists -----
    if (status === 'completed' || state === JOB_STATES.DONE) {
      if (job.downloadId != null && deps.lookupDownload) {
        try {
          const dl = await deps.lookupDownload(job.downloadId);
          if (dl && dl.exists === false) {
            await deps.updateJob(job.id, {
              status: 'error',
              state: JOB_STATES.FAILED,
              errorCode: ERROR_CODES.FINAL_FILE_MISSING,
              error: 'Final file missing — download completed earlier but the file was deleted',
              speedBps: 0,
              eta: 0
            });
            missingFinalJobIds.push(job.id);
          }
        } catch {
          // ignore lookup failures
        }
      }
      continue;
    }

    if (status === 'needs_refresh' || state === JOB_STATES.NEEDS_REFRESH) {
      needsRefreshCount += 1;
      if (job.engine === 'browser') hasUnfinishedWorkerJobs = true;
      continue;
    }

    // User-paused jobs stay paused; previously-recovered non-user-paused jobs remain eligible for auto-resume
    if (status === 'paused' || state === JOB_STATES.PAUSED) {
      if (job.engine === 'browser') {
        hasUnfinishedWorkerJobs = true;
        if (deps.verifyTailJob) {
          try {
            await deps.verifyTailJob(job.id);
          } catch {
            // ignore
          }
        }
      }
      if (job.recovered && job.userPaused !== true) {
        recoveredJobIds.push(job.id);
      }
      continue;
    }

    const isOrphan =
      ORPHAN_STATUSES.has(status) ||
      ORPHAN_STATES.has(/** @type {any} */ (state));

    if (!isOrphan) continue;

    if (job.engine === 'browser') {
      hasUnfinishedWorkerJobs = true;

      // Live worker still owns this job — leave it alone (host respawn race)
      if (liveWorkerJobs.has(job.id) && reason === 'host_respawn') {
        continue;
      }

      // Reconcile crash mid-handoff
      if (job.stagedHandoff && job.downloadId != null && deps.lookupDownload) {
        try {
          const dl = await deps.lookupDownload(job.downloadId);
          const expectedSize = job.expectedSize || job.totalBytes || 0;
          if (
            dl &&
            dl.complete &&
            dl.exists !== false &&
            (!expectedSize || !dl.fileSize || dl.fileSize === expectedSize)
          ) {
            const sizeBytes = dl.fileSize > 0 ? dl.fileSize : expectedSize;
            const completed = await deps.updateJob(job.id, {
              status: 'completed',
              state: JOB_STATES.DONE,
              progress: 100,
              speedBps: 0,
              eta: 0,
              totalBytes: sizeBytes,
              recovered: false,
              error: '',
              errorCode: ''
            });
            if (deps.clearHeaderRules) await deps.clearHeaderRules(job.id);
            if (completed && deps.addHistoryEntry) await deps.addHistoryEntry(completed);
            continue;
          }
        } catch {
          // fall through to pause normalization
        }
      }

      if (deps.verifyTailJob) {
        try {
          await deps.verifyTailJob(job.id);
        } catch {
          // verify failure must not block recovery — chunks stay unverified
        }
      }

      await deps.updateJob(job.id, {
        status: 'paused',
        state: JOB_STATES.PAUSED,
        speedBps: 0,
        eta: 0,
        recovered: true,
        userPaused: false,
        error: reason === 'host_respawn'
          ? 'Engine host restarted — resuming…'
          : 'Recovered after browser restart — resuming…',
        errorCode: ''
      });
      recoveredJobIds.push(job.id);
    } else {
      // Native jobs: normalize to paused (companion will re-attach separately)
      await deps.updateJob(job.id, {
        status: 'paused',
        state: JOB_STATES.PAUSED,
        speedBps: 0,
        eta: 0,
        recovered: true,
        error: 'Recovered after restart — resume when companion is connected'
      });
      recoveredJobIds.push(job.id);
    }
  }

  const recoveredCount = recoveredJobIds.length;
  const missingFinalCount = missingFinalJobIds.length;

  /** @type {RecoveryBanner | null} */
  let banner = null;
  if (recoveredCount > 0 || missingFinalCount > 0 || needsRefreshCount > 0) {
    banner = {
      recoveredCount,
      missingFinalCount,
      needsRefreshCount,
      recoveredJobIds,
      missingFinalJobIds,
      reason,
      at: Date.now(),
      dismissed: false
    };
    if (deps.saveBanner) await deps.saveBanner(banner);
  } else if (deps.saveBanner && reason !== 'host_respawn') {
    // Clear stale banner on clean startup with nothing to recover
    await deps.saveBanner(null);
  }

  // Auto-resume recovered downloads by default unless user explicitly disabled `auto_resume_recovered`.
  // Respects `maxParallelDownloads` and queue priority: top N auto-resume, overflow jobs wait in `queued`.
  if (deps.getSettings && deps.autoResumeJob && recoveredJobIds.length > 0) {
    try {
      const settings = await deps.getSettings();
      if (settings?.auto_resume_recovered !== false) {
        const latestJobs = await deps.listJobs();
        const byId = new Map(latestJobs.map((j) => [j.id, j]));
        const maxParallel = Math.max(1, Math.min(10, Math.round(Number(settings?.maxParallelDownloads) || 2)));
        const orderedIds = [...recoveredJobIds].sort((a, b) => compareQueueJobs(byId.get(a), byId.get(b)));

        const toResumeNow = orderedIds.slice(0, maxParallel);
        const toQueueOverflow = orderedIds.slice(maxParallel);

        for (const id of toQueueOverflow) {
          await deps.updateJob(id, {
            status: 'queued',
            state: JOB_STATES.QUEUED,
            speedBps: 0,
            eta: 0,
            recovered: false,
            userPaused: false,
            error: 'Queued — waiting for parallel slot'
          });
        }

        for (const id of toResumeNow) {
          await deps.autoResumeJob(id).catch(() => {});
        }
      }
    } catch {
      // ignore
    }
  }

  return {
    recoveredCount,
    missingFinalCount,
    needsRefreshCount,
    recoveredJobIds,
    missingFinalJobIds,
    hasUnfinishedWorkerJobs,
    banner
  };
}

/**
 * Persist / clear the recovery banner in chrome.storage.local.
 * @param {RecoveryBanner | null} banner
 * @returns {Promise<void>}
 */
export async function saveRecoveryBanner(banner) {
  if (!banner) {
    await chrome.storage.local.remove(STORAGE_KEYS.RECOVERY_BANNER);
    return;
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.RECOVERY_BANNER]: banner });
}

/**
 * @returns {Promise<RecoveryBanner | null>}
 */
export async function getRecoveryBanner() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.RECOVERY_BANNER);
  const raw = res[STORAGE_KEYS.RECOVERY_BANNER];
  return raw && typeof raw === 'object' ? raw : null;
}

/**
 * @returns {Promise<void>}
 */
export async function dismissRecoveryBanner() {
  const banner = await getRecoveryBanner();
  if (!banner) return;
  await chrome.storage.local.set({
    [STORAGE_KEYS.RECOVERY_BANNER]: { ...banner, dismissed: true }
  });
}

/**
 * Detect a sleep/wake or long clock gap since the last observed activity.
 * @param {number} lastActivityAt
 * @param {number} [now]
 * @param {number} [gapMs]
 * @returns {boolean}
 */
export function isClockGap(lastActivityAt, now = Date.now(), gapMs = 90_000) {
  if (!lastActivityAt || lastActivityAt <= 0) return false;
  return now - lastActivityAt > gapMs;
}

/**
 * Normalize a journal state for recovery (used by unit tests / worker VERIFY path).
 * @param {string} state
 * @returns {string}
 */
export function normalizeRecoveredState(state) {
  if (state === JOB_STATES.DONE || state === JOB_STATES.FAILED || state === JOB_STATES.NEEDS_REFRESH) {
    return state;
  }
  if (state === JOB_STATES.WAITING_NETWORK) return JOB_STATES.WAITING_NETWORK;
  if (canTransition(/** @type {any} */ (state), JOB_STATES.PAUSED) || ORPHAN_STATES.has(/** @type {any} */ (state))) {
    return JOB_STATES.PAUSED;
  }
  return state;
}
