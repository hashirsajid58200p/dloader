// @ts-check
// Dedicated Engine Worker (runs inside Chrome Offscreen Document and Firefox persistent Manager tab).
// Phase 3 routes all direct files through the crash-only OPFS + IndexedDB RangeDownloadEngine;
// HLS / split / MP3 stay on processor.js until Phase 4 moves them onto the same journal.

import {
  cancelProcessorJob,
  pauseProcessorJob,
  resumeProcessorJob,
  runProcessorJob
} from './processor.js';
import { RangeDownloadEngine } from './range-engine.js';
import { DurableJobStore } from '../storage/durable-store.js';

const durableStore = new DurableJobStore();
const rangeEngine = new RangeDownloadEngine({ durableStore });

/** @type {Set<string>} */
const runningLegacyJobIds = new Set();

function makeRangeCallbacks() {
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
     * @param {{ file: File, filename: string, sizeBytes: number, expectedSize: number | null, restartReason?: string }} payload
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
        restartReason: payload.restartReason || ''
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
        activeJobIds: [...rangeEngine.getActiveJobIds(), ...runningLegacyJobIds],
        ts: Date.now()
      });
      return;

    case 'START_JOB': {
      const jobId = String(msg.jobId || '');
      if (!jobId) return;

      const isDirectRange = msg.format?.protocol === 'direct' && !msg.format?.audioUrl;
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
          makeRangeCallbacks()
        );
        return;
      }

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
      } else {
        rangeEngine.pauseJob(jobId, makeRangeCallbacks()).catch(() => {});
      }
      return;
    }

    case 'RESUME_JOB': {
      const jobId = String(msg.jobId || '');
      if (runningLegacyJobIds.has(jobId)) {
        resumeProcessorJob(jobId);
      } else {
        rangeEngine.resumeJob(jobId, makeRangeCallbacks(), {
          newUrl: msg.newUrl || undefined,
          connections: msg.threads ? Number(msg.threads) : undefined,
          speedLimitBps: msg.speedLimitBps !== undefined ? Number(msg.speedLimitBps) : undefined
        }).catch(() => {});
      }
      return;
    }

    case 'CANCEL_JOB': {
      const jobId = String(msg.jobId || '');
      runningLegacyJobIds.delete(jobId);
      cancelProcessorJob(jobId);
      rangeEngine.cancelJob(jobId).catch(() => {});
      return;
    }

    case 'CONFIRM_HANDOFF_COMPLETE':
      rangeEngine.confirmHandoffComplete(String(msg.jobId || ''), Number(msg.finalSizeBytes) || 0).catch(() => {});
      return;

    case 'HANDOFF_FAILED':
      rangeEngine.markHandoffFailed(String(msg.jobId || ''), String(msg.reason || 'Handoff failed')).catch(() => {});
      return;

    case 'SET_SPEED_LIMIT':
      if (msg.jobId) {
        rangeEngine.setJobSpeedLimit(String(msg.jobId), Number(msg.bytesPerSec) || 0).catch(() => {});
      } else {
        rangeEngine.setGlobalSpeedLimit(Number(msg.bytesPerSec) || 0);
      }
      return;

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
