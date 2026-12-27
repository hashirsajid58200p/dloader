// @ts-check
// Shared Engine Host Bridge (runs in Chrome offscreen.html and Firefox persistent manager.html).
// Spawns and supervises the dedicated engine Worker, manages host-side Blob URLs for downloads.download,
// and emits periodic HOST_HEARTBEAT pings so the background script detects and respawns dead hosts.

import { HOST_HEARTBEAT, HOST_URLS } from '../shared/constants.js';
import { createId } from '../shared/schema.js';
import { ensurePersistentStorage } from '../storage/quota.js';

/**
 * Mount the dedicated engine worker bridge in the current host page.
 * @param {{ hostKind: 'offscreen' | 'manager' }} opts
 */
export function initEngineHostBridge({ hostKind }) {
  ensurePersistentStorage().catch(() => {});
  const hostId = createId(`host_${hostKind}`);
  /** @type {Worker | null} */
  let worker = null;
  let workerAlive = false;
  let workerSpawning = false;
  /** @type {string} */
  let workerError = '';
  let isLeader = false;
  let disposed = false;
  /** @type {(() => void) | null} */
  let releaseLeaderLock = null;
  /** @type {ReturnType<typeof setInterval> | null} */
  let hbTimer = null;
  /** @type {Set<string>} */
  const activeJobIds = new Set();
  /** @type {Map<string, string>} */
  const blobUrls = new Map();

  /** @type {Map<string, (resp: any) => void>} */
  const rpcWaiters = new Map();

  const mediabunnyWorkerUrl = chrome.runtime.getURL(HOST_URLS.MEDIABUNNY_WORKER);
  const engineWorkerUrl = chrome.runtime.getURL(HOST_URLS.ENGINE_WORKER);

  /** @type {Array<() => void>} */
  let workerReadyWaiters = [];
  /** @type {string | null} */
  let blobWorkerUrl = null;
  let spawnGeneration = 0;

  function notifyWorkerReady() {
    workerAlive = true;
    workerSpawning = false;
    workerError = '';
    const waiters = workerReadyWaiters.splice(0, workerReadyWaiters.length);
    for (const wfn of waiters) wfn();
  }

  function ensureWorkerStarted() {
    if (worker && workerAlive) return;
    if (workerSpawning && !workerError) return;
    spawnWorker();
  }

  function waitForWorkerReady(timeoutMs = 12000) {
    if (workerAlive && worker) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        workerReadyWaiters = workerReadyWaiters.filter((w) => w !== onReady);
        resolve(false);
      }, timeoutMs);
      const onReady = () => {
        clearTimeout(timer);
        resolve(true);
      };
      workerReadyWaiters.push(onReady);
    });
  }

  /**
   * @param {Worker} w
   * @param {number} gen
   */
  function attachWorkerHandlers(w, gen) {
    w.onmessage = (event) => {
      if (gen !== spawnGeneration) return;
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.event === 'RPC_RESULT' && msg.reqId && rpcWaiters.has(msg.reqId)) {
        const resolve = rpcWaiters.get(msg.reqId);
        rpcWaiters.delete(msg.reqId);
        resolve?.(msg.result);
        return;
      }

      if (msg.event === 'WORKER_READY' || msg.event === 'PONG') {
        notifyWorkerReady();
        sendHeartbeat();
        return;
      }

      if (msg.event === 'PROGRESS') {
        chrome.runtime.sendMessage({
          action: 'OFFSCREEN_PROGRESS',
          jobId: msg.jobId,
          ...(msg.data || {})
        }).catch(() => {});
        return;
      }

      if (msg.event === 'READY_FOR_SAVE') {
        activeJobIds.delete(msg.jobId);
        const blobUrl = URL.createObjectURL(msg.blob);
        blobUrls.set(msg.jobId, blobUrl);
        chrome.runtime.sendMessage({
          action: 'OFFSCREEN_READY_FOR_SAVE',
          jobId: msg.jobId,
          blobUrl,
          filename: msg.filename,
          sizeBytes: msg.sizeBytes,
          expectedSize: msg.expectedSize ?? msg.sizeBytes,
          stagedHandoff: Boolean(msg.stagedHandoff),
          restartReason: msg.restartReason || '',
          fallbackWarning: msg.fallbackWarning || ''
        }).catch(() => {});
        return;
      }

      if (msg.event === 'ERROR') {
        activeJobIds.delete(msg.jobId);
        chrome.runtime.sendMessage({
          action: 'OFFSCREEN_ERROR',
          jobId: msg.jobId,
          state: msg.state || 'failed',
          errorCode: msg.errorCode || '',
          error: msg.error || 'Download failed'
        }).catch(() => {});
      }
    };

    w.onerror = (err) => {
      if (gen !== spawnGeneration) return;
      workerAlive = false;
      workerError = err?.message || 'Engine worker crashed';
      const errMsg = workerError;
      for (const jobId of [...activeJobIds]) {
        activeJobIds.delete(jobId);
        chrome.runtime.sendMessage({
          action: 'OFFSCREEN_ERROR',
          jobId,
          error: errMsg
        }).catch(() => {});
      }
      // One automatic respawn; START path also respawns on demand.
      setTimeout(() => {
        if (!disposed && isLeader && gen === spawnGeneration) spawnWorker();
      }, 250);
      sendHeartbeat();
    };
  }

  /**
   * Firefox temporary add-ons occasionally fail `new Worker(moz-extension://…)` — fall back to a blob URL.
   * @returns {Promise<Worker>}
   */
  async function createEngineWorker() {
    try {
      return new Worker(engineWorkerUrl);
    } catch (err) {
      workerError = err?.message || String(err);
    }

    const resp = await fetch(engineWorkerUrl);
    if (!resp.ok) {
      throw new Error(`Failed to fetch engine worker (${resp.status})`);
    }
    const code = await resp.text();
    if (blobWorkerUrl) {
      try {
        URL.revokeObjectURL(blobWorkerUrl);
      } catch {
        // ignore
      }
    }
    blobWorkerUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    return new Worker(blobWorkerUrl);
  }

  function spawnWorker() {
    spawnGeneration += 1;
    const gen = spawnGeneration;
    workerSpawning = true;
    if (worker) {
      try {
        worker.terminate();
      } catch {
        // ignore
      }
    }
    worker = null;
    workerAlive = false;

    createEngineWorker()
      .then((w) => {
        if (disposed || gen !== spawnGeneration) {
          try {
            w.terminate();
          } catch {
            // ignore
          }
          return;
        }
        worker = w;
        attachWorkerHandlers(w, gen);
        // Safety: if WORKER_READY is missed, a PING after load still marks alive via PONG.
        setTimeout(() => {
          if (disposed || gen !== spawnGeneration || workerAlive || !worker) return;
          try {
            worker.postMessage({ cmd: 'PING' });
          } catch {
            // ignore
          }
        }, 1500);
      })
      .catch((err) => {
        if (gen !== spawnGeneration) return;
        workerSpawning = false;
        workerError = err?.message || String(err);
        sendHeartbeat();
      });
  }

  function revokeBlob(jobId) {
    const url = blobUrls.get(jobId);
    if (url) {
      URL.revokeObjectURL(url);
      blobUrls.delete(jobId);
    }
  }

  function sendHeartbeat() {
    chrome.runtime.sendMessage({
      action: 'HOST_HEARTBEAT',
      hostId,
      hostKind,
      workerAlive,
      workerError,
      activeJobIds: Array.from(activeJobIds),
      ts: Date.now()
    }).catch(() => {});
  }

  function becomeLeader() {
    if (disposed || isLeader) return;
    isLeader = true;
    spawnWorker();
    sendHeartbeat();
    hbTimer = setInterval(() => {
      if (!isLeader || disposed) return;
      if (worker) {
        try {
          worker.postMessage({ cmd: 'PING' });
        } catch {
          workerAlive = false;
          spawnWorker();
        }
      } else if (!workerError) {
        spawnWorker();
      }
      sendHeartbeat();
    }, HOST_HEARTBEAT.INTERVAL_MS);
  }

  // Chrome offscreen: keep Web Locks single-leader (multiple offscreen docs shouldn't exist, but be safe).
  // Firefox Manager: use a live BroadcastChannel ping (150ms) so a second Manager tab stays UI-only
  // without spawning a duplicate Engine Worker, while a dead/zombie tab can never hold leadership.
  /** @type {BroadcastChannel | null} */
  let leaderChannel = null;
  if (hostKind === 'offscreen' && typeof navigator !== 'undefined' && navigator.locks?.request) {
    navigator.locks.request('dloader_engine_host_leader', async () => {
      if (disposed) return;
      becomeLeader();
      await new Promise((resolve) => {
        releaseLeaderLock = () => resolve(undefined);
        if (disposed) resolve(undefined);
      });
    }).catch(() => {
      becomeLeader();
    });
  } else if (hostKind === 'manager' && typeof BroadcastChannel !== 'undefined') {
    leaderChannel = new BroadcastChannel('dloader_manager_host_leader');
    let existingLeaderReplied = false;
    leaderChannel.onmessage = (ev) => {
      const m = ev.data;
      if (!m || m.from === hostId) return;
      if (m.type === 'WHO_IS_LEADER' && isLeader && !disposed) {
        leaderChannel?.postMessage({ type: 'I_AM_LEADER', from: hostId });
      } else if (m.type === 'I_AM_LEADER') {
        existingLeaderReplied = true;
      } else if (m.type === 'LEADER_EXIT' && !isLeader && !disposed) {
        // Previous leader closed — contest cleanly with a tiny jitter
        existingLeaderReplied = false;
        leaderChannel?.postMessage({ type: 'WHO_IS_LEADER', from: hostId });
        setTimeout(() => {
          if (!existingLeaderReplied && !disposed) becomeLeader();
        }, 120 + Math.floor(Math.random() * 80));
      }
    };
    leaderChannel.postMessage({ type: 'WHO_IS_LEADER', from: hostId });
    setTimeout(() => {
      if (!existingLeaderReplied && !disposed) {
        becomeLeader();
        leaderChannel?.postMessage({ type: 'I_AM_LEADER', from: hostId });
      }
    }, 150);
  } else {
    becomeLeader();
  }

  const acceptedTargets = new Set(['engine_host', hostKind === 'offscreen' ? 'offscreen' : 'manager_worker']);

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!isLeader || !msg || !acceptedTargets.has(msg.target)) return false;

    switch (msg.action) {
      case 'HOST_PING':
        // Respond even while the worker is still parsing — background can proceed to START,
        // which waits for WORKER_READY separately.
        sendResponse({
          ok: true,
          hostId,
          hostKind,
          workerAlive,
          workerError,
          activeJobIds: Array.from(activeJobIds),
          ts: Date.now()
        });
        return true;

      case 'START_ENGINE_JOB':
      case 'START_OFFSCREEN_DOWNLOAD':
      case 'START_WORKER_DOWNLOAD': {
        ensureWorkerStarted();
        const startReqId = createId('rpc');
        activeJobIds.add(msg.jobId);
        (async () => {
          const ready = workerAlive || (await waitForWorkerReady(15000));
          if (!ready || !worker) {
            activeJobIds.delete(msg.jobId);
            sendResponse({
              ok: false,
              error: workerError
                ? `Engine worker failed: ${workerError}`
                : 'Engine worker failed to become ready (keep Manager tab open)'
            });
            return;
          }
          const ackPromise = new Promise((resolve) => {
            const timer = setTimeout(() => {
              if (rpcWaiters.has(startReqId)) {
                rpcWaiters.delete(startReqId);
                resolve({ ok: false, error: 'Worker start ack timeout' });
              }
            }, 8000);
            rpcWaiters.set(startReqId, (result) => {
              clearTimeout(timer);
              resolve(result || { ok: true });
            });
          });
          worker.postMessage({
            cmd: 'START_JOB',
            reqId: startReqId,
            jobId: msg.jobId,
            filename: msg.filename,
            title: msg.title,
            host: msg.host,
            pageUrl: msg.pageUrl,
            format: msg.format,
            headers: msg.headers,
            threads: msg.threads,
            speedLimitBps: msg.speedLimitBps,
            globalSpeedLimitBps: msg.globalSpeedLimitBps,
            chunkSize: msg.chunkSize,
            mediabunnyWorkerUrl
          });
          const ack = await ackPromise;
          if (!ack?.ok) activeJobIds.delete(msg.jobId);
          sendResponse(ack?.ok ? { ok: true, hostId } : { ok: false, error: ack?.error || 'Start failed', hostId });
        })().catch((err) => {
          activeJobIds.delete(msg.jobId);
          sendResponse({ ok: false, error: err?.message || String(err) });
        });
        return true;
      }

      case 'PAUSE_ENGINE_JOB':
      case 'PAUSE_OFFSCREEN_JOB':
        activeJobIds.delete(msg.jobId);
        worker?.postMessage({ cmd: 'PAUSE_JOB', jobId: msg.jobId });
        sendResponse({ ok: true });
        return true;

      case 'RESUME_ENGINE_JOB':
      case 'RESUME_OFFSCREEN_JOB': {
        ensureWorkerStarted();
        activeJobIds.add(msg.jobId);
        (async () => {
          const ready = workerAlive || (await waitForWorkerReady(15000));
          if (!ready || !worker) {
            activeJobIds.delete(msg.jobId);
            sendResponse({ ok: false, error: workerError || 'Engine worker failed to become ready' });
            return;
          }
          worker.postMessage({
            cmd: 'RESUME_JOB',
            jobId: msg.jobId,
            newUrl: msg.newUrl,
            newAudioUrl: msg.newAudioUrl,
            headers: msg.headers,
            refreshPlan: msg.refreshPlan,
            format: msg.format,
            filename: msg.filename,
            title: msg.title,
            host: msg.host,
            pageUrl: msg.pageUrl,
            threads: msg.threads,
            speedLimitBps: msg.speedLimitBps,
            globalSpeedLimitBps: msg.globalSpeedLimitBps,
            mediabunnyWorkerUrl
          });
          sendResponse({ ok: true });
        })().catch((err) => {
          activeJobIds.delete(msg.jobId);
          sendResponse({ ok: false, error: err?.message || String(err) });
        });
        return true;
      }

      case 'VERIFY_TAIL_JOB': {
        ensureWorkerStarted();
        const reqId = createId('rpc');
        (async () => {
          const ready = workerAlive || (await waitForWorkerReady(15000));
          if (!ready || !worker) {
            sendResponse({ ok: false, error: workerError || 'Engine worker failed to become ready' });
            return;
          }
          const timer = setTimeout(() => {
            if (rpcWaiters.has(reqId)) {
              rpcWaiters.delete(reqId);
              sendResponse({ ok: false, error: 'VERIFY_TAIL_JOB timeout' });
            }
          }, 12000);
          rpcWaiters.set(reqId, (result) => {
            clearTimeout(timer);
            sendResponse(result);
          });
          worker.postMessage({
            cmd: 'VERIFY_TAIL_JOB',
            reqId,
            jobId: msg.jobId,
            tailCount: msg.tailCount || 4
          });
        })().catch((err) => {
          sendResponse({ ok: false, error: err?.message || String(err) });
        });
        return true;
      }

      case 'CONFIRM_HANDOFF_COMPLETE':
        worker?.postMessage({
          cmd: 'CONFIRM_HANDOFF_COMPLETE',
          jobId: msg.jobId,
          finalSizeBytes: msg.finalSizeBytes
        });
        revokeBlob(msg.jobId);
        sendResponse({ ok: true });
        return true;

      case 'HANDOFF_FAILED':
        worker?.postMessage({
          cmd: 'HANDOFF_FAILED',
          jobId: msg.jobId,
          reason: msg.reason
        });
        revokeBlob(msg.jobId);
        sendResponse({ ok: true });
        return true;

      case 'SET_SPEED_LIMIT':
        worker?.postMessage({
          cmd: 'SET_SPEED_LIMIT',
          jobId: msg.jobId || '',
          bytesPerSec: msg.bytesPerSec || 0
        });
        sendResponse({ ok: true });
        return true;

      case 'SET_JOB_CONNECTIONS':
        worker?.postMessage({
          cmd: 'SET_JOB_CONNECTIONS',
          jobId: msg.jobId || '',
          connections: msg.connections || 4
        });
        sendResponse({ ok: true });
        return true;

      case 'RENAME_ENGINE_JOB':
        worker?.postMessage({
          cmd: 'RENAME_JOB',
          jobId: msg.jobId || '',
          filename: msg.filename || ''
        });
        sendResponse({ ok: true });
        return true;

      case 'CANCEL_ENGINE_JOB':
      case 'CANCEL_OFFSCREEN_JOB':
        activeJobIds.delete(msg.jobId);
        worker?.postMessage({ cmd: 'CANCEL_JOB', jobId: msg.jobId });
        revokeBlob(msg.jobId);
        sendResponse({ ok: true });
        return true;

      case 'STORAGE_SELF_TEST': {
        ensureWorkerStarted();
        const reqId = createId('rpc');
        (async () => {
          const ready = workerAlive || (await waitForWorkerReady(15000));
          if (!ready || !worker) {
            sendResponse({ ok: false, error: workerError || 'Engine worker not ready' });
            return;
          }
          rpcWaiters.set(reqId, (result) => sendResponse(result));
          worker.postMessage({
            cmd: 'STORAGE_SELF_TEST',
            reqId,
            phase: msg.phase || 'write',
            jobId: msg.jobId || 'opfs_probe_job'
          });
        })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
        return true;
      }

      case 'CHAOS_SET_STORAGE_ESTIMATE': {
        ensureWorkerStarted();
        const reqId = createId('rpc');
        (async () => {
          const ready = workerAlive || (await waitForWorkerReady(15000));
          if (!ready || !worker) {
            sendResponse({ ok: false, error: workerError || 'Engine worker not ready' });
            return;
          }
          rpcWaiters.set(reqId, (result) => sendResponse(result));
          worker.postMessage({
            cmd: 'SET_CHAOS_STORAGE_ESTIMATE',
            reqId,
            estimate: msg.estimate ?? null
          });
        })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
        return true;
      }

      case 'REVOKE_BLOB_URL':
        revokeBlob(msg.jobId);
        sendResponse({ ok: true });
        return true;

      default:
        return false;
    }
  });

  if (typeof window !== 'undefined' && leaderChannel) {
    window.addEventListener('pagehide', () => {
      if (isLeader) {
        try { leaderChannel?.postMessage({ type: 'LEADER_EXIT', from: hostId }); } catch {}
      }
      try { leaderChannel?.close(); } catch {}
    });
  }

  return {
    hostId,
    dispose() {
      const wasLeader = isLeader;
      disposed = true;
      isLeader = false;
      if (leaderChannel) {
        if (wasLeader) {
          try { leaderChannel.postMessage({ type: 'LEADER_EXIT', from: hostId }); } catch {}
        }
        try { leaderChannel.close(); } catch {}
        leaderChannel = null;
      }
      if (hbTimer) {
        clearInterval(hbTimer);
        hbTimer = null;
      }
      worker?.terminate();
      worker = null;
      if (blobWorkerUrl) {
        try {
          URL.revokeObjectURL(blobWorkerUrl);
        } catch {
          // ignore
        }
        blobWorkerUrl = null;
      }
      for (const jobId of [...blobUrls.keys()]) revokeBlob(jobId);
      if (releaseLeaderLock) {
        const fn = releaseLeaderLock;
        releaseLeaderLock = null;
        fn();
      }
    }
  };
}
