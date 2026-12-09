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

  /** @type {Array<() => void>} */
  let workerReadyWaiters = [];

  function waitForWorkerReady(timeoutMs = 8000) {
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

  function spawnWorker() {
    if (worker) {
      try {
        worker.terminate();
      } catch {
        // ignore
      }
    }
    const w = new Worker(chrome.runtime.getURL(HOST_URLS.ENGINE_WORKER));
    worker = w;
    // Do NOT mark alive until WORKER_READY — avoids false host pings before the script evaluates.
    workerAlive = false;

    w.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.event === 'RPC_RESULT' && msg.reqId && rpcWaiters.has(msg.reqId)) {
        const resolve = rpcWaiters.get(msg.reqId);
        rpcWaiters.delete(msg.reqId);
        resolve?.(msg.result);
        return;
      }

      if (msg.event === 'WORKER_READY' || msg.event === 'PONG') {
        workerAlive = true;
        const waiters = workerReadyWaiters.splice(0, workerReadyWaiters.length);
        for (const wfn of waiters) wfn();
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
      workerAlive = false;
      const errMsg = err?.message || 'Engine worker crashed';
      for (const jobId of [...activeJobIds]) {
        activeJobIds.delete(jobId);
        chrome.runtime.sendMessage({
          action: 'OFFSCREEN_ERROR',
          jobId,
          error: errMsg
        }).catch(() => {});
      }
      // Crash-only respawn: immediately spin up a fresh worker for future/resumed jobs
      spawnWorker();
      sendHeartbeat();
    };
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
      } else {
        spawnWorker();
      }
      sendHeartbeat();
    }, HOST_HEARTBEAT.INTERVAL_MS);
  }

  // Single-leader election via Web Locks API: guarantees that even if Firefox session-restore
  // or the user opens multiple `manager.html` tabs, STRICTLY ONE host spawns the Engine Worker
  // and handles `engine_host` commands. Standby tabs promote automatically if the leader closes/crashes.
  //
  // If the lock is held by a discarded zombie document, waiting forever leaves downloads stuck at
  // Starting — fall back to becoming leader after a short wait (duplicate leaders are worse than
  // a dead host; ensureEngineHost forceNew closes extras).
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    let lockedIn = false;
    const lockWait = navigator.locks.request('dloader_engine_host_leader', async () => {
      lockedIn = true;
      if (disposed) return;
      becomeLeader();
      await new Promise((resolve) => {
        releaseLeaderLock = () => resolve(undefined);
        if (disposed) resolve(undefined);
      });
    });
    lockWait.catch(() => {
      if (!disposed && !isLeader) becomeLeader();
    });
    setTimeout(() => {
      if (!disposed && !isLeader && !lockedIn) becomeLeader();
    }, 2500);
  } else {
    becomeLeader();
  }

  const acceptedTargets = new Set(['engine_host', hostKind === 'offscreen' ? 'offscreen' : 'manager_worker']);

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!isLeader || !msg || !acceptedTargets.has(msg.target)) return false;

    switch (msg.action) {
      case 'HOST_PING':
        sendResponse({
          ok: true,
          hostId,
          hostKind,
          workerAlive,
          activeJobIds: Array.from(activeJobIds),
          ts: Date.now()
        });
        return true;

      case 'START_ENGINE_JOB':
      case 'START_OFFSCREEN_DOWNLOAD':
      case 'START_WORKER_DOWNLOAD': {
        if (!worker || !workerAlive) spawnWorker();
        const startReqId = createId('rpc');
        activeJobIds.add(msg.jobId);
        (async () => {
          const ready = workerAlive || (await waitForWorkerReady(8000));
          if (!ready || !worker) {
            activeJobIds.delete(msg.jobId);
            sendResponse({ ok: false, error: 'Engine worker failed to become ready' });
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
      case 'RESUME_OFFSCREEN_JOB':
        if (!worker || !workerAlive) spawnWorker();
        activeJobIds.add(msg.jobId);
        worker?.postMessage({
          cmd: 'RESUME_JOB',
          jobId: msg.jobId,
          newUrl: msg.newUrl,
          newAudioUrl: msg.newAudioUrl,
          headers: msg.headers,
          refreshPlan: msg.refreshPlan,
          threads: msg.threads,
          speedLimitBps: msg.speedLimitBps,
          mediabunnyWorkerUrl
        });
        sendResponse({ ok: true });
        return true;

      case 'VERIFY_TAIL_JOB': {
        if (!worker || !workerAlive) spawnWorker();
        const reqId = createId('rpc');
        rpcWaiters.set(reqId, (result) => sendResponse(result));
        worker?.postMessage({
          cmd: 'VERIFY_TAIL_JOB',
          reqId,
          jobId: msg.jobId,
          tailCount: msg.tailCount || 4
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

      case 'CANCEL_ENGINE_JOB':
      case 'CANCEL_OFFSCREEN_JOB':
        activeJobIds.delete(msg.jobId);
        worker?.postMessage({ cmd: 'CANCEL_JOB', jobId: msg.jobId });
        revokeBlob(msg.jobId);
        sendResponse({ ok: true });
        return true;

      case 'STORAGE_SELF_TEST': {
        if (!worker || !workerAlive) spawnWorker();
        const reqId = createId('rpc');
        rpcWaiters.set(reqId, (result) => sendResponse(result));
        worker?.postMessage({
          cmd: 'STORAGE_SELF_TEST',
          reqId,
          phase: msg.phase || 'write',
          jobId: msg.jobId || 'opfs_probe_job'
        });
        return true;
      }

      case 'CHAOS_SET_STORAGE_ESTIMATE': {
        if (!worker || !workerAlive) spawnWorker();
        const reqId = createId('rpc');
        rpcWaiters.set(reqId, (result) => sendResponse(result));
        worker?.postMessage({
          cmd: 'SET_CHAOS_STORAGE_ESTIMATE',
          reqId,
          estimate: msg.estimate ?? null
        });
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

  return {
    hostId,
    dispose() {
      disposed = true;
      isLeader = false;
      if (hbTimer) {
        clearInterval(hbTimer);
        hbTimer = null;
      }
      worker?.terminate();
      worker = null;
      for (const jobId of [...blobUrls.keys()]) revokeBlob(jobId);
      if (releaseLeaderLock) {
        const fn = releaseLeaderLock;
        releaseLeaderLock = null;
        fn();
      }
    }
  };
}
