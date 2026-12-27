// @ts-check
// Dedicated Engine Worker (runs inside Chrome Offscreen Document and Firefox persistent Manager tab).
// Phase 3+4 routes direct files through RangeDownloadEngine and HLS / DASH / Split streams through
// SegmentDownloadEngine, both sharing one crash-only OPFS + IndexedDB DurableJobStore and a unified
// live-adjustable TokenBucketLimiter. Legacy MP3 audio transcoding stays on processor.js.

import {
  cancelProcessorJob,
  pauseProcessorJob,
  resumeProcessorJob,
  runProcessorJob
} from './processor.js';
import { RangeDownloadEngine } from './range-engine.js';
import { TokenBucketLimiter } from './rate-limiter.js';
import { SegmentDownloadEngine } from './segment-engine.js';
import { DurableJobStore } from '../storage/durable-store.js';

const durableStore = new DurableJobStore();
const sharedGlobalLimiter = new TokenBucketLimiter(0);
const rangeEngine = new RangeDownloadEngine({
  durableStore,
  globalLimiter: sharedGlobalLimiter
});
const segmentEngine = new SegmentDownloadEngine({
  durableStore,
  globalLimiter: sharedGlobalLimiter
});

/** @type {Set<string>} */
const runningLegacyJobIds = new Set();

function makeDurableCallbacks() {
  return {
    /**
     * @param {string} jobId
     * @param {Record<string, any>} snapshot
     */
    onProgress(jobId, snapshot) {
      self.postMessage({ event: 'PROGRESS', jobId, data: snapshot });
    },
    /**
     * @param {string} jobId
     * @param {{
     *   file: File,
     *   filename: string,
     *   sizeBytes: number,
     *   expectedSize: number | null,
     *   restartReason?: string,
     *   fallbackWarning?: string
     * }} payload
     */
    async onReadyForHandoff(jobId, payload) {
      self.postMessage({
        event: 'READY_FOR_SAVE',
        jobId,
        blob: payload.file,
        filename: payload.filename,
        sizeBytes: payload.sizeBytes,
        expectedSize: payload.expectedSize,
        stagedHandoff: true,
        restartReason: payload.restartReason || '',
        fallbackWarning: payload.fallbackWarning || ''
      });
    },
    /**
     * @param {string} jobId
     * @param {{ state: string, errorCode: string, errorMessage: string }} err
     */
    async onError(jobId, err) {
      self.postMessage({
        event: 'ERROR',
        jobId,
        state: err.state,
        errorCode: err.errorCode,
        error: err.errorMessage
      });
    }
  };
}

/**
 * Resolve which durable engine owns `jobId` (checks active maps first, then persisted journal layout).
 * @param {string} jobId
 * @returns {Promise<'range' | 'segments' | 'none'>}
 */
async function resolveDurableEngineKind(jobId) {
  if (segmentEngine.getActiveJobIds().includes(jobId)) return 'segments';
  if (rangeEngine.getActiveJobIds().includes(jobId)) return 'range';
  try {
    const loaded = await durableStore.loadOrRecoverJob(jobId);
    if (loaded.record?.layout === 'segments') return 'segments';
    if (loaded.record?.layout === 'range') return 'range';
  } catch {
    // ignore
  }
  return 'none';
}

/**
 * Run an end-to-end OPFS SyncAccessHandle + IndexedDB strict journal probe inside the real Worker.
 * @param {'write' | 'verify' | 'cleanup'} phase
 * @param {string} jobId
 */
async function runDurableStorageProbe(phase, jobId) {
  const segJobId = `${jobId}_segs`;
  const chunk0 = new Uint8Array(64 * 1024);
  const chunk1 = new Uint8Array(64 * 1024);
  for (let i = 0; i < chunk0.length; i++) {
    chunk0[i] = (i * 31 + 7) & 0xff;
    chunk1[i] = (i * 17 + 13) & 0xff;
  }

  if (phase === 'write') {
    const persistRes = await durableStore.init();
    await durableStore.removeJob(jobId);
    await durableStore.removeJob(segJobId);

    await durableStore.createJob({
      id: jobId,
      layout: 'range',
      source: { url: 'http://127.0.0.1/probe.bin' },
      totalSize: chunk0.byteLength + chunk1.byteLength,
      chunkSize: chunk0.byteLength,
      filename: 'probe.bin'
    });
    await durableStore.commitChunk(jobId, 1, chunk1);
    await durableStore.commitChunk(jobId, 0, chunk0);
    durableStore.opfs.closeRangeHandle(jobId);

    await durableStore.createJob({
      id: segJobId,
      layout: 'segments',
      source: { url: 'http://127.0.0.1/probe.m3u8' },
      segmentCount: 2,
      filename: 'probe.mp4'
    });
    await durableStore.commitChunk(segJobId, 0, chunk0);
    await durableStore.commitChunk(segJobId, 1, chunk1);

    const vRange = await durableStore.verifyAll(jobId, { readSliceBytes: 16384 });
    const vSegs = await durableStore.verifyAll(segJobId, { readSliceBytes: 16384 });
    return { ok: vRange.ok && vSegs.ok, persistRes, vRange, vSegs };
  }

  if (phase === 'verify') {
    await durableStore.init();
    const tailRange = await durableStore.verifyTail(jobId, { tailCount: 2, readSliceBytes: 16384 });
    const allRange = await durableStore.verifyAll(jobId, { readSliceBytes: 16384 });
    const allSegs = await durableStore.verifyAll(segJobId, { readSliceBytes: 16384 });
    const file = await durableStore.opfs.getStagedFile(jobId);
    return {
      ok: tailRange.ok && allRange.ok && allSegs.ok && file.size === chunk0.byteLength + chunk1.byteLength,
      tailRange,
      allRange,
      allSegs,
      stagedFileSize: file.size
    };
  }

  await durableStore.removeJob(jobId);
  await durableStore.removeJob(segJobId);
  return { ok: true };
}

self.onmessage = (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  switch (msg.cmd) {
    case 'PING':
      self.postMessage({
        event: 'PONG',
        reqId: msg.reqId || null,
        activeJobIds: [
          ...rangeEngine.getActiveJobIds(),
          ...segmentEngine.getActiveJobIds(),
          ...runningLegacyJobIds
        ],
        ts: Date.now()
      });
      return;

    case 'START_JOB': {
      const jobId = String(msg.jobId || '');
      if (!jobId) {
        if (msg.reqId) {
          self.postMessage({ event: 'RPC_RESULT', reqId: msg.reqId, result: { ok: false, error: 'Missing jobId' } });
        }
        return;
      }

      // Ack immediately so the host knows the worker accepted the job (before long probes).
      if (msg.reqId) {
        self.postMessage({ event: 'RPC_RESULT', reqId: msg.reqId, result: { ok: true } });
      }
      self.postMessage({
        event: 'PROGRESS',
        jobId,
        data: {
          progress: 0,
          status: 'downloading',
          state: 'downloading',
          speedBps: 0,
          eta: 0,
          downloadedBytes: 0,
          totalBytes: 0,
          error: 'Probing media server…'
        }
      });

      // Local chaos only: allow testserver hosts to inject a fake storage.estimate().
      const chaosEstimate = msg.format?.__chaosStorageEstimate;
      const host = String(msg.host || '');
      if (
        chaosEstimate &&
        typeof chaosEstimate === 'object' &&
        (host === '127.0.0.1' || host === 'localhost')
      ) {
        durableStore.setStorageManager({
          estimate: async () => ({
            usage: Number(chaosEstimate.usage) || 0,
            quota: Number(chaosEstimate.quota) || 0
          })
        });
      }

      if (msg.globalSpeedLimitBps !== undefined) {
        sharedGlobalLimiter.setLimit(Number(msg.globalSpeedLimitBps) || 0);
      }

      const protocol = String(msg.format?.protocol || 'direct');
      const isDirectRange = protocol === 'direct' && !msg.format?.audioUrl;
      const isSegmentDurable = protocol === 'hls' || protocol === 'dash' || protocol === 'split';
      const callbacks = makeDurableCallbacks();

      if (isDirectRange) {
        rangeEngine.startJob(
          {
            jobId,
            url: msg.format.url,
            filename: msg.filename,
            title: msg.title || msg.filename,
            host: msg.host || '',
            ext: msg.format.ext || 'mp4',
            headers: msg.headers || {},
            format: msg.format,
            pageUrl: msg.pageUrl || '',
            connections: Math.min(16, Math.max(1, Number(msg.threads) || 4)),
            speedLimitBps: Number(msg.speedLimitBps) || 0,
            chunkSize: Number(msg.chunkSize) || 0
          },
          callbacks
        ).catch((err) => {
          callbacks.onError(jobId, {
            state: 'failed',
            errorCode: err?.code || 'http_error',
            errorMessage: err?.message || String(err)
          });
        });
        return;
      }

      if (isSegmentDurable) {
        segmentEngine.startJob(
          {
            jobId,
            url: msg.format.url,
            audioUrl: msg.format.audioUrl || undefined,
            protocol: /** @type {'hls' | 'dash' | 'split'} */ (protocol),
            filename: msg.filename,
            title: msg.title || msg.filename,
            host: msg.host || '',
            ext: msg.format.ext || 'mp4',
            headers: msg.headers || {},
            format: msg.format,
            pageUrl: msg.pageUrl || '',
            connections: Math.min(8, Math.max(1, Number(msg.threads) || 4)),
            speedLimitBps: Number(msg.speedLimitBps) || 0,
            mediabunnyWorkerUrl: msg.mediabunnyWorkerUrl || ''
          },
          callbacks
        ).catch((err) => {
          callbacks.onError(jobId, {
            state: 'failed',
            errorCode: err?.code || 'http_error',
            errorMessage: err?.message || String(err)
          });
        });
        return;
      }

      // Legacy MP3 transcode path
      runningLegacyJobIds.add(jobId);
      runProcessorJob(
        {
          jobId,
          filename: msg.filename,
          format: msg.format,
          threads: msg.threads,
          skipObjectUrl: true,
          workerUrl: msg.mediabunnyWorkerUrl || ''
        },
        {
          onProgress(id, data) {
            self.postMessage({ event: 'PROGRESS', jobId: id, data });
          },
          async onReadyForSave(id, payload) {
            runningLegacyJobIds.delete(id);
            self.postMessage({
              event: 'READY_FOR_SAVE',
              jobId: id,
              blob: payload.blob,
              filename: payload.filename,
              sizeBytes: payload.sizeBytes,
              expectedSize: payload.sizeBytes,
              stagedHandoff: false
            });
          },
          async onError(id, error) {
            runningLegacyJobIds.delete(id);
            self.postMessage({ event: 'ERROR', jobId: id, error });
          }
        }
      ).finally(() => {
        runningLegacyJobIds.delete(jobId);
      });
      return;
    }

    case 'PAUSE_JOB': {
      const jobId = String(msg.jobId || '');
      if (runningLegacyJobIds.has(jobId)) {
        pauseProcessorJob(jobId);
        return;
      }
      resolveDurableEngineKind(jobId)
        .then((kind) => {
          if (kind === 'segments') return segmentEngine.pauseJob(jobId, makeDurableCallbacks());
          if (kind === 'range') return rangeEngine.pauseJob(jobId, makeDurableCallbacks());
        })
        .catch(() => {});
      return;
    }

    case 'RESUME_JOB': {
      const jobId = String(msg.jobId || '');
      if (msg.globalSpeedLimitBps !== undefined) {
        sharedGlobalLimiter.setLimit(Number(msg.globalSpeedLimitBps) || 0);
      }
      if (runningLegacyJobIds.has(jobId)) {
        resumeProcessorJob(jobId);
        return;
      }
      resolveDurableEngineKind(jobId)
        .then((kind) => {
          const callbacks = makeDurableCallbacks();
          if (kind === 'none' && msg.format?.url) {
            // Job failed during initial probe (0% before journal creation) — start cleanly with refreshed URL.
            if (msg.globalSpeedLimitBps !== undefined) {
        sharedGlobalLimiter.setLimit(Number(msg.globalSpeedLimitBps) || 0);
      }

      const protocol = String(msg.format?.protocol || 'direct');
            const url = msg.newUrl || msg.format.url;
            const audioUrl = msg.newAudioUrl || msg.format.audioUrl || undefined;
            if (protocol === 'hls' || protocol === 'dash' || protocol === 'split') {
              return segmentEngine.startJob(
                {
                  jobId,
                  url,
                  audioUrl,
                  protocol: /** @type {'hls' | 'dash' | 'split'} */ (protocol),
                  filename: msg.filename || 'video.mp4',
                  title: msg.title || msg.filename || 'Video',
                  host: msg.host || '',
                  ext: msg.format.ext || 'mp4',
                  headers: msg.headers || {},
                  format: { ...msg.format, url, audioUrl: audioUrl || null },
                  pageUrl: msg.pageUrl || '',
                  connections: Math.min(8, Math.max(1, Number(msg.threads) || 4)),
                  speedLimitBps: Number(msg.speedLimitBps) || 0,
                  mediabunnyWorkerUrl: msg.mediabunnyWorkerUrl || ''
                },
                callbacks
              );
            }
            if (protocol === 'direct' && !audioUrl) {
              return rangeEngine.startJob(
                {
                  jobId,
                  url,
                  filename: msg.filename || 'video.mp4',
                  title: msg.title || msg.filename || 'Video',
                  host: msg.host || '',
                  ext: msg.format.ext || 'mp4',
                  headers: msg.headers || {},
                  format: { ...msg.format, url },
                  pageUrl: msg.pageUrl || '',
                  connections: Math.min(16, Math.max(1, Number(msg.threads) || 4)),
                  speedLimitBps: Number(msg.speedLimitBps) || 0
                },
                callbacks
              );
            }
          }
          if (kind === 'segments') {
            return segmentEngine.resumeJob(jobId, callbacks, {
              newUrl: msg.newUrl || undefined,
              newAudioUrl: msg.newAudioUrl || undefined,
              headers: msg.headers || undefined,
              refreshPlan: Boolean(msg.refreshPlan || msg.newUrl),
              connections: msg.threads ? Number(msg.threads) : undefined,
              speedLimitBps: msg.speedLimitBps !== undefined ? Number(msg.speedLimitBps) : undefined,
              workerUrl: msg.mediabunnyWorkerUrl || ''
            });
          }
          return rangeEngine.resumeJob(jobId, callbacks, {
            newUrl: msg.newUrl || undefined,
            headers: msg.headers || undefined,
            connections: msg.threads ? Number(msg.threads) : undefined,
            speedLimitBps: msg.speedLimitBps !== undefined ? Number(msg.speedLimitBps) : undefined
          });
        })
        .catch(() => {});
      return;
    }

    case 'VERIFY_TAIL_JOB': {
      const jobId = String(msg.jobId || '');
      durableStore
        .verifyTail(jobId, { tailCount: Number(msg.tailCount) || 4 })
        .then((result) => {
          self.postMessage({ event: 'RPC_RESULT', reqId: msg.reqId, result: { ok: true, ...result } });
        })
        .catch((err) => {
          self.postMessage({
            event: 'RPC_RESULT',
            reqId: msg.reqId,
            result: { ok: false, error: err?.message || String(err), code: err?.code || '' }
          });
        });
      return;
    }

    case 'SET_CHAOS_STORAGE_ESTIMATE': {
      // Local chaos harness only: inject a fake navigator.storage.estimate() result.
      const estimate = msg.estimate;
      if (estimate && typeof estimate === 'object') {
        durableStore.setStorageManager({
          estimate: async () => ({
            usage: Number(estimate.usage) || 0,
            quota: Number(estimate.quota) || 0
          })
        });
      } else {
        durableStore.setStorageManager(undefined);
      }
      self.postMessage({ event: 'RPC_RESULT', reqId: msg.reqId || null, result: { ok: true } });
      return;
    }

    case 'CANCEL_JOB': {
      const jobId = String(msg.jobId || '');
      runningLegacyJobIds.delete(jobId);
      cancelProcessorJob(jobId);
      rangeEngine.cancelJob(jobId).catch(() => {});
      segmentEngine.cancelJob(jobId).catch(() => {});
      return;
    }

    case 'CONFIRM_HANDOFF_COMPLETE': {
      const jobId = String(msg.jobId || '');
      const finalSize = Number(msg.finalSizeBytes) || 0;
      resolveDurableEngineKind(jobId)
        .then(async (kind) => {
          if (kind === 'segments') {
            await segmentEngine.confirmHandoffComplete(jobId, finalSize);
          } else {
            await rangeEngine.confirmHandoffComplete(jobId, finalSize);
          }
        })
        .catch(() => {});
      return;
    }

    case 'HANDOFF_FAILED': {
      const jobId = String(msg.jobId || '');
      const reason = String(msg.reason || 'Handoff failed');
      resolveDurableEngineKind(jobId)
        .then((kind) => {
          if (kind === 'segments') return segmentEngine.markHandoffFailed(jobId, reason);
          return rangeEngine.markHandoffFailed(jobId, reason);
        })
        .catch(() => {});
      return;
    }

    case 'SET_SPEED_LIMIT': {
      const bps = Number(msg.bytesPerSec) || 0;
      if (msg.jobId) {
        const jobId = String(msg.jobId);
        resolveDurableEngineKind(jobId)
          .then((kind) => {
            if (kind === 'segments') return segmentEngine.setJobSpeedLimit(jobId, bps);
            return rangeEngine.setJobSpeedLimit(jobId, bps);
          })
          .catch(() => {});
      } else {
        sharedGlobalLimiter.setLimit(bps);
      }
      return;
    }

    case 'SET_JOB_CONNECTIONS': {
      const jobId = String(msg.jobId || '');
      const connections = Number(msg.connections) || 4;
      if (jobId) {
        resolveDurableEngineKind(jobId)
          .then((kind) => {
            if (kind === 'segments') return segmentEngine.setJobConnections(jobId, connections);
            return rangeEngine.setJobConnections(jobId, connections);
          })
          .catch(() => {});
      }
      return;
    }

    case 'RENAME_JOB': {
      const jobId = String(msg.jobId || '');
      const filename = String(msg.filename || '');
      if (jobId && filename) {
        resolveDurableEngineKind(jobId)
          .then((kind) => {
            if (kind === 'segments') return segmentEngine.renameJob(jobId, filename);
            return rangeEngine.renameJob(jobId, filename);
          })
          .catch(() => {});
      }
      return;
    }

    case 'STORAGE_SELF_TEST':
      runDurableStorageProbe(msg.phase || 'write', msg.jobId || 'opfs_probe_job')
        .then((result) => {
          self.postMessage({ event: 'RPC_RESULT', reqId: msg.reqId, result });
        })
        .catch((err) => {
          self.postMessage({
            event: 'RPC_RESULT',
            reqId: msg.reqId,
            result: { ok: false, error: err?.message || String(err), code: err?.code || '' }
          });
        });
      return;

    default:
      return;
  }
};

// Signal host that the bundled worker evaluated successfully (mediabunny + engines loaded).
self.postMessage({ event: 'WORKER_READY', ts: Date.now() });
