// @ts-check
// Explicit download job state machine.
// Only transitions listed in ALLOWED_TRANSITIONS are permitted.

import { DloaderError, ERROR_CODES } from '../shared/errors.js';

/** @typedef {import('../storage/journal.js').JobState} JobState */

export const JOB_STATES = Object.freeze({
  QUEUED: /** @type {JobState} */ ('queued'),
  DOWNLOADING: /** @type {JobState} */ ('downloading'),
  PAUSED: /** @type {JobState} */ ('paused'),
  WAITING_NETWORK: /** @type {JobState} */ ('waiting_network'),
  NEEDS_REFRESH: /** @type {JobState} */ ('needs_refresh'),
  VERIFYING: /** @type {JobState} */ ('verifying'),
  ASSEMBLING: /** @type {JobState} */ ('assembling'),
  HANDOFF: /** @type {JobState} */ ('handoff'),
  DONE: /** @type {JobState} */ ('done'),
  FAILED: /** @type {JobState} */ ('failed')
});

/** @type {Readonly<Record<JobState, ReadonlyArray<JobState>>>} */
export const ALLOWED_TRANSITIONS = Object.freeze({
  queued: ['downloading', 'paused', 'waiting_network', 'needs_refresh', 'failed'],
  downloading: ['paused', 'waiting_network', 'needs_refresh', 'verifying', 'failed', 'queued'],
  paused: ['queued', 'downloading', 'verifying', 'needs_refresh', 'failed'],
  waiting_network: ['downloading', 'paused', 'needs_refresh', 'failed'],
  needs_refresh: ['downloading', 'paused', 'waiting_network', 'failed', 'queued'],
  verifying: ['downloading', 'assembling', 'handoff', 'paused', 'failed'],
  assembling: ['handoff', 'paused', 'failed', 'verifying', 'downloading'],
  handoff: ['done', 'failed', 'paused', 'verifying', 'downloading'],
  done: ['failed'], // e.g. final_file_missing if user deleted file later
  failed: ['queued', 'downloading', 'paused', 'needs_refresh']
});

/**
 * Check whether transitioning `from -> to` is permitted by the state machine.
 * Self-transitions (`from === to`) are treated as idempotent no-ops.
 * @param {JobState} from
 * @param {JobState} to
 * @returns {boolean}
 */
export function canTransition(from, to) {
  if (from === to) return true;
  const allowed = ALLOWED_TRANSITIONS[from];
  return Array.isArray(allowed) && allowed.includes(to);
}

/**
 * Assert and return `to` if transition `from -> to` is legal; otherwise throw a typed error.
 * @param {JobState} from
 * @param {JobState} to
 * @returns {JobState}
 */
export function assertTransition(from, to) {
  if (!canTransition(from, to)) {
    throw new DloaderError(
      ERROR_CODES.STORAGE_CORRUPT,
      `Illegal job state transition: ${from} -> ${to}`,
      { details: { from, to } }
    );
  }
  return to;
}

/**
 * Map internal canonical JobState to legacy UI status string where older UI checks exist,
 * while preserving the exact canonical state on `job.state`.
 * @param {JobState} state
 * @returns {string}
 */
export function stateToLegacyStatus(state) {
  switch (state) {
    case 'done':
      return 'completed';
    case 'failed':
      return 'error';
    case 'waiting_network':
      return 'waiting';
    case 'verifying':
    case 'assembling':
    case 'handoff':
      return 'muxing';
    case 'needs_refresh':
      return 'needs_refresh';
    default:
      return state;
  }
}

/**
 * @param {string} state
 * @returns {boolean}
 */
export function isActiveJobState(state) {
  return (
    state === 'queued' ||
    state === 'downloading' ||
    state === 'waiting_network' ||
    state === 'verifying' ||
    state === 'assembling' ||
    state === 'handoff' ||
    state === 'muxing' ||
    state === 'waiting'
  );
}
