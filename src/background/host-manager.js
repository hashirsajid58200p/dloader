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
 * @property {string} [workerError]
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
    workerError: String(payload.workerError || ''),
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
  // Host tab/offscreen responding is enough; worker may still be booting.
  if (!state || !state.lastHeartbeatAt) return false;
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
  // Host presence is enough — worker may still be parsing the 1MB+ bundle.
  // START_ENGINE_JOB waits for WORKER_READY separately.
  if (resp && resp.ok) {
    return await recordHostHeartbeat(resp);
  }
  return null;
}

/**
 * Close every Manager tab for this extension (releases Web Locks held by zombie hosts).
 */
export async function closeAllManagerTabs() {
  const targetUrl = chrome.runtime.getURL(HOST_URLS.MANAGER);
  const existing = await chrome.tabs.query({ url: targetUrl });
  await Promise.all(
    existing.map((t) => (t.id != null ? chrome.tabs.remove(t.id).catch(() => {}) : Promise.resolve()))
  );
}

/**
 * Open or focus the Firefox / Chrome Download Manager tab.
 * @param {boolean} [focus]
 * @param {{ forceNew?: boolean }} [opts] forceNew closes existing Manager tabs first (Firefox zombie recovery)
 */
export async function ensureManagerTab(focus = false, opts = {}) {
  const targetUrl = chrome.runtime.getURL(HOST_URLS.MANAGER);
  if (opts.forceNew) {
    await closeAllManagerTabs();
    await new Promise((r) => setTimeout(r, 300));
  } else {
    const existing = await chrome.tabs.query({ url: targetUrl });
    if (existing.length > 0 && existing[0].id != null) {
      if (focus) await chrome.tabs.update(existing[0].id, { active: true });
      return existing[0];
    }
  }
  const tab = await chrome.tabs.create({ url: targetUrl, active: focus });
  await new Promise((r) => setTimeout(r, 700));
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
 * @param {number} attempts
 * @param {number} pingMs
 * @returns {Promise<boolean>}
 */
async function pingUntilReady(attempts, pingMs) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const pong = await pingEngineHost(pingMs);
    if (pong) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

/**
 * Ensure the engine host (Chrome Offscreen Document or Firefox Manager Tab) is alive and responding.
 * If the host is dead or unresponsive, respawns it and invokes `onRespawn` (triggering recovery).
 * @param {{ forceRespawn?: boolean, onRespawn?: () => Promise<void> | void }} [opts]
 * @returns {Promise<boolean>}
 */
export async function ensureEngineHost(opts = {}) {
  const { forceRespawn = false, onRespawn } = opts;

  const outcome = await withStorageLock('engine_host_lifecycle', async () => {
    if (!forceRespawn) {
      const state = await getHostHeartbeatState();
      if (isHeartbeatFresh(state)) {
        const pong = await pingEngineHost(1200);
        if (pong) return { ok: true, respawned: false };
      }
    }

    if (creatingHostPromise) {
      await creatingHostPromise;
      // Do not assume ready — fall through and ping (avoids false-ready races).
    } else {
      creatingHostPromise = (async () => {
        if (IS_FIREFOX) {
          // Firefox engine host IS the Manager tab. forceNew on respawn so a zombie tab
          // holding the Web Lock cannot block a fresh leader forever.
          await ensureManagerTab(true, { forceNew: forceRespawn });
          await new Promise((r) => setTimeout(r, 1200));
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

    // Keep this short — a ready Manager answers HOST_PING immediately (even before worker READY).
    const pingAttempts = IS_FIREFOX ? 10 : 6;
    if (await pingUntilReady(pingAttempts, 600)) {
      return { ok: true, respawned: true };
    }

    // Firefox: discard zombie Manager tabs and open a fresh host once.
    if (IS_FIREFOX) {
      await ensureManagerTab(true, { forceNew: true });
      await new Promise((r) => setTimeout(r, 1000));
      if (await pingUntilReady(12, 600)) {
        return { ok: true, respawned: true };
      }
    }

    return { ok: false, respawned: false };
  });

  // Run recovery callback OUTSIDE engine_host_lifecycle lock so verifyTailJob / sendToEngineHost cannot deadlock.
  if (outcome.ok && outcome.respawned && onRespawn) {
    await onRespawn();
  }
  return outcome.ok;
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
      throw new Error('Engine host failed to become ready — open Manager and retry');
    }
  }
  const timeoutMs = opts.timeoutMs ?? 20000;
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
    // One hard respawn + retry for Firefox zombie hosts that passed ping then died.
    if (IS_FIREFOX && opts.ensureAlive) {
      const alive = await ensureEngineHost({ forceRespawn: true, onRespawn: opts.onRespawn });
      if (alive) {
        const retry = await Promise.race([
          chrome.runtime.sendMessage({ target: 'engine_host', ...payload }),
          new Promise((_, reject) => {
            setTimeout(() => reject(new Error('Engine host retry timeout')), timeoutMs);
          })
        ]);
        if (retry?.ok) return retry;
        throw new Error(retry?.error || resp?.error || 'Engine host did not acknowledge start');
      }
    }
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
