// @ts-check
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isClockGap,
  normalizeRecoveredState,
  runRecoveryPass
} from '../src/background/recovery.js';

describe('recovery pass', () => {
  it('normalizes orphaned downloading jobs to paused with recovered flag', async () => {
    /** @type {any[]} */
    const jobs = [
      {
        id: 'job_a',
        engine: 'browser',
        status: 'downloading',
        state: 'downloading',
        progress: 40
      },
      {
        id: 'job_b',
        engine: 'browser',
        status: 'paused',
        state: 'paused',
        recovered: false
      },
      {
        id: 'job_c',
        engine: 'browser',
        status: 'completed',
        state: 'done',
        downloadId: 7,
        totalBytes: 100
      }
    ];

    /** @type {string[]} */
    const verified = [];
    /** @type {any[]} */
    const patches = [];

    const result = await runRecoveryPass('startup', {
      async listJobs() {
        return jobs.map((j) => ({ ...j }));
      },
      async updateJob(jobId, patch) {
        patches.push({ jobId, patch });
        const idx = jobs.findIndex((j) => j.id === jobId);
        if (idx >= 0) jobs[idx] = { ...jobs[idx], ...patch };
        return jobs[idx];
      },
      async getHostHeartbeatState() {
        return { activeJobIds: [], ts: Date.now() };
      },
      isHeartbeatFresh() {
        return false;
      },
      async verifyTailJob(jobId) {
        verified.push(jobId);
        return { ok: true, verified: 2, invalidated: 0 };
      },
      async lookupDownload(downloadId) {
        if (downloadId === 7) return { exists: false, complete: true, fileSize: 0 };
        return null;
      },
      async saveBanner() {}
    });

    assert.equal(result.recoveredCount, 1);
    assert.ok(result.recoveredJobIds.includes('job_a'));
    assert.equal(result.missingFinalCount, 1);
    assert.ok(result.missingFinalJobIds.includes('job_c'));
    assert.ok(verified.includes('job_a'));
    assert.ok(verified.includes('job_b'));

    const pausePatch = patches.find((p) => p.jobId === 'job_a');
    assert.equal(pausePatch?.patch.status, 'paused');
    assert.equal(pausePatch?.patch.recovered, true);

    const missingPatch = patches.find((p) => p.jobId === 'job_c');
    assert.equal(missingPatch?.patch.errorCode, 'final_file_missing');
  });

  it('leaves live worker jobs alone on host_respawn', async () => {
    /** @type {any[]} */
    const jobs = [
      { id: 'live', engine: 'browser', status: 'downloading', state: 'downloading' }
    ];
    let updated = 0;
    const result = await runRecoveryPass('host_respawn', {
      async listJobs() {
        return jobs;
      },
      async updateJob() {
        updated += 1;
        return null;
      },
      async getHostHeartbeatState() {
        return { activeJobIds: ['live'], ts: Date.now() };
      },
      isHeartbeatFresh() {
        return true;
      },
      async saveBanner() {}
    });
    assert.equal(result.recoveredCount, 0);
    assert.equal(updated, 0);
    assert.equal(result.hasUnfinishedWorkerJobs, true);
  });

  it('detects sleep/wake clock gaps', () => {
    assert.equal(isClockGap(Date.now() - 1000, Date.now(), 90_000), false);
    assert.equal(isClockGap(Date.now() - 120_000, Date.now(), 90_000), true);
    assert.equal(normalizeRecoveredState('downloading'), 'paused');
    assert.equal(normalizeRecoveredState('needs_refresh'), 'needs_refresh');
    assert.equal(normalizeRecoveredState('done'), 'done');
  });
});
