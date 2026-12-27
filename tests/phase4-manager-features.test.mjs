// Phase 4 reproduction tests — Manager features, queue priority, parallel limit,
// speed limit isolation, rename before saving, pause/resume all, thumbnails, retry, copy error details.
// Written BEFORE fixes per Rule 2; every test here must fail before Phase 4 edits and pass after.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { IDBFactory } from 'fake-indexeddb';

import * as schema from '../src/shared/schema.js';
import * as errorActions from '../src/shared/error-actions.js';
import { runRecoveryPass as runRecoveryPassCore } from '../src/background/recovery.js';
import { RangeDownloadEngine } from '../src/engine/range-engine.js';
import { DurableJobStore } from '../src/storage/durable-store.js';
import { JournalStore } from '../src/storage/journal.js';
import { OpfsStagingStore } from '../src/storage/opfs.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeInMemoryStore() {
  const journal = new JournalStore({ idbFactory: new IDBFactory(), dbName: `p4_${Date.now()}_${Math.random()}` });
  const fakeHandle = {
    getSize: () => 0,
    truncate: () => {},
    write: (buf) => buf.byteLength,
    read: () => 0,
    flush: () => {},
    close: () => {}
  };
  const fakeDir = {
    async getDirectoryHandle() { return fakeDir; },
    async getFileHandle() { return { createSyncAccessHandle: async () => fakeHandle, getFile: async () => new File([], 'x') }; },
    async removeEntry() {}
  };
  const opfs = new OpfsStagingStore({ getRootDir: async () => fakeDir });
  return new DurableJobStore({ journal, opfs });
}

test('Phase 4 — Manager features & existing control bug reproductions', async (t) => {
  await t.test('Bug 1: Queue priority & parallel limit scheduler orders high > normal > low and enforces maxParallel', async () => {
    assert.ok(
      Number.isInteger(schema.DEFAULT_SETTINGS.maxParallelDownloads) && schema.DEFAULT_SETTINGS.maxParallelDownloads >= 1,
      'DEFAULT_SETTINGS.maxParallelDownloads must be defined'
    );
    const sched = await import('../src/background/queue-scheduler.js');

    const jobs = [
      { id: 'j_low', status: 'queued', priority: 'low', queueOrder: 1, createdAt: 100 },
      { id: 'j_norm', status: 'queued', priority: 'normal', queueOrder: 2, createdAt: 200 },
      { id: 'j_high', status: 'queued', priority: 'high', queueOrder: 3, createdAt: 300 },
      { id: 'j_done', status: 'completed', priority: 'high', queueOrder: 0, createdAt: 50 }
    ];

    const sorted = sched.sortJobsByQueuePriority(jobs);
    assert.deepEqual(
      sorted.map((j) => j.id),
      ['j_high', 'j_norm', 'j_low', 'j_done'],
      'Active/queued jobs must sort high > normal > low before completed jobs'
    );

    const toStart = sched.selectJobsToStart(jobs, 2);
    assert.deepEqual(toStart.map((j) => j.id), ['j_high', 'j_norm'], 'Should start top 2 highest-priority queued jobs');

    // When maxParallel is lowered from 2 to 1 while 2 are downloading, demote lowest-priority active job
    const runningJobs = [
      { id: 'j_high', status: 'downloading', engine: 'browser', priority: 'high', queueOrder: 1 },
      { id: 'j_low', status: 'downloading', engine: 'browser', priority: 'low', queueOrder: 2 }
    ];
    const toDemote = sched.selectJobsToDemote(runningJobs, 1);
    assert.deepEqual(toDemote.map((j) => j.id), ['j_low'], 'Lowering parallel limit must demote lowest-priority active job');
  });

  await t.test('Bug 2: Per-job connections & renameJob persist in durable journal across restart', async () => {
    const store = makeInMemoryStore();
    await store.init();
    const engine = new RangeDownloadEngine({ durableStore: store });

    await store.createJob({
      id: 'job_mgr_1',
      layout: 'range',
      source: { url: 'http://127.0.0.1/file.mp4' },
      totalSize: 1024 * 1024,
      chunkSize: 128 * 1024,
      filename: 'original.mp4',
      connections: 4,
      speedLimitBps: 500_000
    });

    assert.equal(typeof engine.renameJob, 'function', 'RangeDownloadEngine must expose renameJob()');
    assert.equal(typeof engine.setJobConnections, 'function', 'RangeDownloadEngine must expose setJobConnections()');

    await engine.renameJob('job_mgr_1', 'My Custom Video.mp4');
    await engine.setJobConnections('job_mgr_1', 2);

    const reloaded = (await store.loadOrRecoverJob('job_mgr_1')).record;
    assert.equal(reloaded.filename, 'My Custom Video.mp4', 'Renamed filename must persist in durable journal');
    assert.equal(reloaded.connections, 2, 'Updated connection count must persist in durable journal');
    assert.equal(reloaded.speedLimitBps, 500_000, 'Per-job speedLimitBps must stay intact');
  });

  await t.test('Bug 3: sanitizeCustomFilename strips path traversal and preserves safe extension', () => {
    assert.equal(typeof schema.sanitizeCustomFilename, 'function', 'schema.sanitizeCustomFilename must exist');
    assert.equal(schema.sanitizeCustomFilename('../evil/path:name', 'mp4'), 'evil path name.mp4');
    assert.equal(schema.sanitizeCustomFilename('lecture-01.mp4', 'mp4'), 'lecture-01.mp4');
    assert.equal(schema.sanitizeCustomFilename('   ', 'webm'), 'video.webm');
  });

  await t.test('Bug 4: Recovery pass respects maxParallelDownloads & priority, queuing excess interrupted jobs while keeping user-paused jobs paused', async () => {
    const jobs = [
      { id: 'j_low', engine: 'browser', status: 'downloading', priority: 'low', queueOrder: 1, userPaused: false, filename: 'low.mp4' },
      { id: 'j_high', engine: 'browser', status: 'downloading', priority: 'high', queueOrder: 2, userPaused: false, filename: 'high.mp4' },
      { id: 'j_user_paused', engine: 'browser', status: 'paused', priority: 'high', queueOrder: 0, userPaused: true, filename: 'paused.mp4' }
    ];
    const patches = new Map();
    const resumed = [];

    await runRecoveryPassCore('startup', {
      listJobs: async () => jobs.map((j) => ({ ...j, ...(patches.get(j.id) || {}) })),
      updateJob: async (id, patch) => {
        patches.set(id, { ...(patches.get(id) || {}), ...patch });
      },
      getHostHeartbeatState: async () => null,
      isHeartbeatFresh: () => false,
      verifyTailJob: async () => ({ ok: true }),
      lookupDownload: async () => null,
      clearHeaderRules: async () => {},
      addHistoryEntry: async () => {},
      saveBanner: async () => {},
      getSettings: async () => ({ auto_resume_recovered: true, maxParallelDownloads: 1 }),
      autoResumeJob: async (id) => { resumed.push(id); }
    });

    assert.deepEqual(resumed, ['j_high'], 'Only top-priority interrupted job should auto-resume when maxParallelDownloads=1');
    assert.equal(patches.get('j_low')?.status, 'queued', 'Excess interrupted job must wait in queued state, not start simultaneously');
    assert.equal(patches.get('j_low')?.userPaused, false, 'Queued overflow job must remain eligible for automatic queue drain');
    assert.equal(patches.get('j_user_paused')?.status, undefined, 'User-paused job must remain untouched and paused');
  });

  await t.test('Bug 5: formatErrorDetails produces clean copyable diagnostic text without leaking credentials', () => {
    assert.equal(typeof errorActions.formatErrorDetails, 'function', 'errorActions.formatErrorDetails must exist');
    const txt = errorActions.formatErrorDetails({
      id: 'job_abc',
      filename: 'clip.mp4',
      host: 'cdn.example.com',
      protocol: 'hls',
      status: 'error',
      state: 'failed',
      errorCode: 'verification_failed',
      error: 'Output duration 10s does not match manifest 600s',
      progress: 91,
      downloadedBytes: 1024 * 1024,
      totalBytes: 2 * 1024 * 1024,
      segmentsDone: 10,
      segmentsTotal: 20,
      headers: { cookie: 'secret=1', authorization: 'Bearer hidden' }
    });
    assert.match(txt, /job_abc/);
    assert.match(txt, /verification_failed/);
    assert.match(txt, /Output duration 10s/);
    assert.match(txt, /clip\.mp4/);
    assert.ok(!txt.includes('secret=1') && !txt.includes('Bearer hidden'), 'Must never include cookies or auth headers');
  });

  await t.test('Bug 6: Manager HTML & job-card expose Pause all, Resume all, Max parallel, Priority, Rename, Thumbnail, and Copy error', () => {
    const html = fs.readFileSync(path.join(ROOT, 'manager.html'), 'utf8');
    const cardSrc = fs.readFileSync(path.join(ROOT, 'src/ui/job-card.js'), 'utf8');

    assert.match(html, /id="mgr-pause-all"/, 'manager.html must have a permanent Pause all button');
    assert.match(html, /id="mgr-resume-all-btn"/, 'manager.html must have a permanent Resume all button');
    assert.match(html, /id="mgr-max-parallel"/, 'manager.html must have a Max parallel downloads control');
    assert.match(cardSrc, /copy_error/, 'job-card.js must support Copy error action');
    assert.match(cardSrc, /rename/, 'job-card.js must support Rename before saving action');
    assert.match(cardSrc, /priority/, 'job-card.js must support Priority control');
    assert.match(cardSrc, /thumbnail/, 'job-card.js must render job thumbnails');
  });
});
