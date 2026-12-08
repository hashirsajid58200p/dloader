// @ts-check
// Dedicated Engine Worker (runs inside Chrome Offscreen Document and Firefox persistent Manager tab).
// Phase 1 hosts the current processor inside a dedicated Worker; Phases 2-4 replace the internals
// with OPFS + IndexedDB journaled chunk/segment engines.

import {
  cancelProcessorJob,
  pauseProcessorJob,
  resumeProcessorJob,
  runProcessorJob
} from './processor.js';
import { DurableJobStore } from '../storage/durable-store.js';

const durableStore = new DurableJobStore();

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

    // 1. Range layout: preallocated payload.bin written out-of-order (chunk 1 then chunk 0)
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

    // 2. Segments layout: one file per segment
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

/** @type {Set<string>} */
const runningJobIds = new Set();

self.onmessage = (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  switch (msg.cmd) {
    case 'PING':
      self.postMessage({
        event: 'PONG',
        reqId: msg.reqId || null,
        activeJobIds: Array.from(runningJobIds),
        ts: Date.now()
      });
      return;

    case 'START_JOB': {
      const jobId = String(msg.jobId || '');
      if (!jobId) return;
      runningJobIds.add(jobId);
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
            runningJobIds.delete(id);
            self.postMessage({
              event: 'READY_FOR_SAVE',
              jobId: id,
              blob: payload.blob,
              filename: payload.filename,
              sizeBytes: payload.sizeBytes
            });
          },
          async onError(id, error) {
            runningJobIds.delete(id);
            self.postMessage({ event: 'ERROR', jobId: id, error });
          }
        }
      ).finally(() => {
        runningJobIds.delete(jobId);
      });
      return;
    }

    case 'PAUSE_JOB':
      pauseProcessorJob(msg.jobId);
      return;

    case 'RESUME_JOB':
      resumeProcessorJob(msg.jobId);
      return;

    case 'CANCEL_JOB':
      runningJobIds.delete(msg.jobId);
      cancelProcessorJob(msg.jobId);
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
