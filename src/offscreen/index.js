// Chrome MV3 Offscreen Document Bridge over src/engine/processor.js

import {
  cancelProcessorJob,
  pauseProcessorJob,
  resumeProcessorJob,
  revokeProcessorBlob,
  runProcessorJob
} from '../engine/processor.js';

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return false;

  switch (msg.action) {
    case 'START_OFFSCREEN_DOWNLOAD':
      runProcessorJob(msg, {
        onProgress(jobId, data) {
          chrome.runtime.sendMessage({ action: 'OFFSCREEN_PROGRESS', jobId, ...data }).catch(() => {});
        },
        async onReadyForSave(jobId, { blobUrl, filename, sizeBytes }) {
          await chrome.runtime.sendMessage({
            action: 'OFFSCREEN_READY_FOR_SAVE',
            jobId,
            blobUrl,
            filename,
            sizeBytes
          });
        },
        async onError(jobId, error) {
          chrome.runtime.sendMessage({ action: 'OFFSCREEN_ERROR', jobId, error }).catch(() => {});
        }
      });
      sendResponse({ ok: true });
      return true;

    case 'PAUSE_OFFSCREEN_JOB':
      pauseProcessorJob(msg.jobId);
      sendResponse({ ok: true });
      return true;

    case 'RESUME_OFFSCREEN_JOB':
      resumeProcessorJob(msg.jobId);
      sendResponse({ ok: true });
      return true;

    case 'CANCEL_OFFSCREEN_JOB':
      cancelProcessorJob(msg.jobId);
      sendResponse({ ok: true });
      return true;

    case 'REVOKE_BLOB_URL':
      revokeProcessorBlob(msg.jobId);
      sendResponse({ ok: true });
      return true;

    default:
      return false;
  }
});
