// @ts-check
// Engine Host Lifecycle & Heartbeat Supervisor (runs in Background SW / Event Page).
// - Chrome: Offscreen Document (`offscreen.html`) with reasons ['WORKERS', 'BLOBS']
// - Firefox: Persistent Manager Tab (`manager.html`)
// Persists heartbeat state in chrome.storage.session so SW restarts know host health immediately.

import { HOST_HEARTBEAT, HOST_URLS, STORAGE_KEYS } from '../shared/constants.js';
import { withStorageLock } from '../shared/storage.js';

/**
 * @typedef {Object} HostHeartbeatState
 * @property {string} hostId
 * @property {'offscreen' | 'manager' | 'unknown'} hostKind
 * @property {boolean} workerAlive
 * @property {string[]} activeJobIds
 * @property {number} lastHeartbeatAt
 */

const IS_FIREFOX = typeof __IS_FIREFOX__ !== 'undefined'
  ? __IS_FIREFOX__
  : (typeof chrome !== 'undefined' && typeof chrome.offscreen === 'undefined');

/** @type {Promise<void> | null} */
let creatingHostPromise = null;
/** @type {ReturnType<typeof setInterval> | null} */
let watchdogTimer = null;

/**
 * Persist latest host heartbeat in chrome.storage.session.
 * @param {Partial<HostHeartbeatState> & { ts?: number }} payload
 * @returns {Promise<HostHeartbeatState>}
 */
export async function recordHostHeartbeat(payload) {
  /** @type {HostHeartbeatState} */
  const next = {
    hostId: String(payload.hostId || ''),
    hostKind: payload.hostKind || (IS_FIREFOX ? 'manager' : 'offscreen'),
    workerAlive: Boolean(payload.workerAlive),
    activeJobIds: Array.isArray(payload.activeJobIds) ? payload.activeJobIds : [],
    lastHeartbeatAt: Number(payload.ts ?? payload.lastHeartbeatAt) || Date.now()
  };
  await chrome.storage.session.set({ [STORAGE_KEYS.ENGINE_HOST_STATE]: next });
  return next;
}

/**
 * Read persisted host heartbeat state.
 * @returns {Promise<HostHeartbeatState | null>}
 */
export async function getHostHeartbeatState() {
  const res = await chrome.storage.session.get(STORAGE_KEYS.ENGINE_HOST_STATE);
  return /** @type {HostHeartbeatState | null} */ (res[STORAGE_KEYS.ENGINE_HOST_STATE] || null);
}

/**
 * Determine whether the recorded heartbeat is fresh and healthy.
 * @param {HostHeartbeatState | null} state
 * @param {number} [now]
 * @returns {boolean}
 */
export function isHeartbeatFresh(state, now = Date.now()) {
  if (!state || !state.workerAlive || !state.lastHeartbeatAt) return false;
  return (now - state.lastHeartbeatAt) <= HOST_HEARTBEAT.STALE_MS;
}

/**
 * Actively ping the engine host to confirm it responds over chrome.runtime messaging.
 * @param {number} [timeoutMs]
 * @returns {Promise<HostHeartbeatState | null>}
 */
export async function pingEngineHost(timeoutMs = HOST_HEARTBEAT.PING_TIMEOUT_MS) {
  const timerPromise = new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs));
  const msgPromise = chrome.runtime.sendMessage({
    target: 'engine_host',
    action: 'HOST_PING'
  }).catch(() => null);

  const resp = await Promise.race([msgPromise, timerPromise]);
  if (resp && resp.ok && resp.workerAlive) {
    return await recordHostHeartbeat(resp);
  }
  return null;
}

/**
 * Open or focus the Firefox / Chrome Download Manager tab.
 * @param {boolean} [focus]
 */
export async function ensureManagerTab(focus = false) {
  const targetUrl = chrome.runtime.getURL(HOST_URLS.MANAGER);
  const existing = await chrome.tabs.query({ url: targetUrl });
  if (existing.length > 0 && existing[0].id != null) {
    if (focus) await chrome.tabs.update(existing[0].id, { active: true });
    return existing[0];
  }
  const tab = await chrome.tabs.create({ url: targetUrl, active: focus });
  await new Promise((r) => setTimeout(r, 450));
  return tab;
}

/**
 * Ensure the Chrome offscreen document exists with reason WORKERS + BLOBS.
 * @param {boolean} [forceRecreate]
 */
async function ensureOffscreenHost(forceRecreate = false) {
  if (IS_FIREFOX || !chrome.offscreen) return;

  const docUrl = chrome.runtime.getURL(HOST_URLS.OFFSCREEN);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [docUrl]
  });

  if (contexts.length > 0 && !forceRecreate) return;
  if (contexts.length > 0 && forceRecreate) {
    await chrome.offscreen.closeDocument().catch(() => {});
  }

  await chrome.offscreen.createDocument({
    url: HOST_URLS.OFFSCREEN,
    reasons: ['WORKERS', 'BLOBS'],
    justification: 'Run dedicated download worker for reliable streaming, muxing, and recovery.'
  });
}

/**
 * Ensure the engine host (Chrome Offscreen Document or Firefox Manager Tab) is alive and responding.
 * If the host is dead or unresponsive, respawns it and invokes `onRespawn` (triggering recovery).
 * @param {{ forceRespawn?: boolean, onRespawn?: () => Promise<void> | void }} [opts]
 * @returns {Promise<boolean>}
 */
export async function ensureEngineHost(opts = {}) {
  const { forceRespawn = false, onRespawn } = opts;

  return withStorageLock('engine_host_lifecycle', async () => {
    if (!forceRespawn) {
      const state = await getHostHeartbeatState();
      if (isHeartbeatFresh(state)) {
        const pong = await pingEngineHost(1200);
        if (pong) return true;
      }
    }

    if (creatingHostPromise) {
      await creatingHostPromise;
      // Do not assume ready — fall through and ping (avoids false-ready races).
    } else {
      creatingHostPromise = (async () => {
        if (IS_FIREFOX) {
          // Firefox engine host IS the Manager tab. Open it and give the bridge time
          // to acquire the Web Lock + spawn the worker (temporary add-ons are slower).
          await ensureManagerTab(true);
          await new Promise((r) => setTimeout(r, 900));
        } else {
          await ensureOffscreenHost(forceRespawn);
        }
      })();

      try {
        await creatingHostPromise;
      } finally {
        creatingHostPromise = null;
      }
    }

    // Verify new host responds to ping (retry briefly while worker initializes)
    const pingAttempts = IS_FIREFOX ? 12 : 6;
    for (let attempt = 0; attempt < pingAttempts; attempt++) {
      const pong = await pingEngineHost(800);
      if (pong) {
        if (onRespawn) await onRespawn();
        return true;
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    return false;
  });
}

/**
 * Send a command message to the dedicated engine host (ensuring host is alive first for start actions).
 * @param {Record<string, any>} payload
 * @param {{ ensureAlive?: boolean, onRespawn?: () => Promise<void> | void, timeoutMs?: number }} [opts]
 * @returns {Promise<any>}
 */
export async function sendToEngineHost(payload, opts = {}) {
  if (opts.ensureAlive) {
    const alive = await ensureEngineHost({ onRespawn: opts.onRespawn });
    if (!alive) {
      throw new Error('Engine host failed to become ready');
    }
  }
  const timeoutMs = opts.timeoutMs ?? 15000;
  const messagePromise = chrome.runtime.sendMessage({
    target: 'engine_host',
    ...payload
  });
  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(() => reject(new Error(`Engine host message timeout (${payload?.action || 'unknown'})`)), timeoutMs);
  });
  const resp = await Promise.race([messagePromise, timeoutPromise]);
  const action = String(payload?.action || '');
  const isStart =
    action === 'START_ENGINE_JOB' ||
    action === 'START_OFFSCREEN_DOWNLOAD' ||
    action === 'START_WORKER_DOWNLOAD';
  if (isStart && (!resp || resp.ok !== true)) {
    throw new Error(resp?.error || 'Engine host did not acknowledge start');
  }
  return resp;
}

/**
 * Start a lightweight heartbeat watchdog while the background context is awake.
 * Checks if any browser-engine jobs are active; if host heartbeat went stale, respawns it and invokes `onHostDied`.
 * @param {() => Promise<boolean>} hasActiveEngineJobs
 * @param {() => Promise<void>} onHostDied
 */
export function startHostWatchdog(hasActiveEngineJobs, onHostDied) {
  if (watchdogTimer) return;
  watchdogTimer = setInterval(async () => {
    try {
      const active = await hasActiveEngineJobs();
      if (!active) return;
      const state = await getHostHeartbeatState();
      if (!isHeartbeatFresh(state)) {
        const pong = await pingEngineHost(1200);
        if (!pong) {
          await ensureEngineHost({ forceRespawn: true, onRespawn: onHostDied });
        }
      }
    } catch {
      // ignore transient watchdog errors
    }
  }, HOST_HEARTBEAT.INTERVAL_MS);
}

export function stopHostWatchdog() {
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
}
