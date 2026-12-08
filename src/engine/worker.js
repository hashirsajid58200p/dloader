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

    default:
      return;
  }
};
