// @ts-check
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

/**
 * Create an async in-memory mock of `chrome.storage` that introduces randomized microtask delays
 * on `get`/`set` to actively expose read-modify-write races if locking is missing.
 */
function installMockChromeStorage() {
  /** @type {Map<string, any>} */
  const localData = new Map();
  /** @type {Map<string, any>} */
  const sessionData = new Map();

  /** @param {Map<string, any>} store */
  function makeArea(store) {
    return {
      async get(keys) {
        await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 4)));
        /** @type {Record<string, any>} */
        const out = {};
        if (keys == null) {
          for (const [k, v] of store.entries()) out[k] = structuredClone(v);
          return out;
        }
        const list = Array.isArray(keys) ? keys : (typeof keys === 'string' ? [keys] : Object.keys(keys));
        for (const k of list) {
          if (store.has(k)) out[k] = structuredClone(store.get(k));
        }
        return out;
      },
      async set(items) {
        await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 4)));
        for (const [k, v] of Object.entries(items)) {
          store.set(k, structuredClone(v));
        }
      },
      async remove(keys) {
        await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 4)));
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) store.delete(k);
      }
    };
  }

  // @ts-ignore test global mock
  globalThis.chrome = {
    storage: {
      local: makeArea(localData),
      session: makeArea(sessionData),
      onChanged: { addListener() {}, removeListener() {} }
    }
  };

  return { localData, sessionData };
}

const {
  addHistoryEntry,
  clearFinishedJobs,
  consumeNotificationMeta,
  deleteJob,
  getHistory,
  getJob,
  getJobIndex,
  isJobStorageChange,
  listJobs,
  putJob,
  saveNotificationMeta,
  updateJobRecord,
  withStorageLock
} = await import('../src/shared/storage.js');

describe('storage layer (per-job keys, index, and single-writer mutex)', () => {
  beforeEach(() => {
    installMockChromeStorage();
  });

  it('serializes 30 concurrent putJob calls without losing any job from job_index', async () => {
    const writes = [];
    for (let i = 0; i < 30; i++) {
      writes.push(
        putJob({
          id: `job_${i}`,
          title: `Video ${i}`,
          filename: `video_${i}.mp4`,
          quality: '1080p',
          ext: 'mp4',
          host: 'example.com',
          sourceUrl: `https://example.com/${i}.mp4`,
          protocol: 'direct',
          engine: 'browser',
          status: 'downloading',
          progress: 0,
          speedBps: 0,
          eta: 0,
          downloadedBytes: 0,
          totalBytes: 1000,
          segmentsDone: 0,
          segmentsTotal: 0,
          downloadId: null,
          filePath: '',
          error: '',
          createdAt: Date.now()
        })
      );
    }
    await Promise.all(writes);
    const ids = await getJobIndex();
    assert.equal(ids.length, 30);
    assert.equal(new Set(ids).size, 30);
    const jobs = await listJobs();
    assert.equal(jobs.length, 30);
  });

  it('serializes concurrent updateJobRecord patches on the same job without clobbering fields', async () => {
    await putJob({
      id: 'race_job',
      title: 'Race Test',
      filename: 'race.mp4',
      quality: '720p',
      ext: 'mp4',
      host: 'example.com',
      sourceUrl: 'https://example.com/race.mp4',
      protocol: 'hls',
      engine: 'browser',
      status: 'downloading',
      progress: 0,
      speedBps: 0,
      eta: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      segmentsDone: 0,
      segmentsTotal: 10,
      downloadId: null,
      filePath: '',
      error: '',
      createdAt: Date.now()
    });

    await Promise.all([
      updateJobRecord('race_job', { progress: 42 }),
      updateJobRecord('race_job', { speedBps: 500000 }),
      updateJobRecord('race_job', { downloadedBytes: 123456 }),
      updateJobRecord('race_job', { segmentsDone: 4 }),
      updateJobRecord('race_job', { downloadId: 77 })
    ]);

    const final = await getJob('race_job');
    assert.ok(final);
    assert.equal(final.progress, 42);
    assert.equal(final.speedBps, 500000);
    assert.equal(final.downloadedBytes, 123456);
    assert.equal(final.segmentsDone, 4);
    assert.equal(final.downloadId, 77);
  });

  it('deletes individual jobs and clears finished jobs cleanly', async () => {
    for (const [id, status] of [['j1', 'downloading'], ['j2', 'completed'], ['j3', 'error'], ['j4', 'paused']]) {
      await putJob({
        id,
        title: id,
        filename: `${id}.mp4`,
        quality: '720p',
        ext: 'mp4',
        host: 'example.com',
        sourceUrl: '',
        protocol: 'direct',
        engine: 'browser',
        status,
        progress: status === 'completed' ? 100 : 10,
        speedBps: 0,
        eta: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        segmentsDone: 0,
        segmentsTotal: 0,
        downloadId: null,
        filePath: '',
        error: '',
        createdAt: Date.now()
      });
    }

    const removed = await clearFinishedJobs();
    assert.deepEqual(removed.map((j) => j.id).sort(), ['j2', 'j3']);
    assert.equal(await getJob('j2'), null);
    assert.equal(await getJob('j3'), null);
    assert.deepEqual((await getJobIndex()).sort(), ['j1', 'j4']);

    await deleteJob('j1');
    assert.deepEqual(await getJobIndex(), ['j4']);
    assert.equal(await getJob('j1'), null);
  });

  it('persists notification metadata across reads and consumes once', async () => {
    await saveNotificationMeta('n1', { downloadId: 99 });
    const hit = await consumeNotificationMeta('n1');
    assert.equal(hit?.downloadId, 99);
    const second = await consumeNotificationMeta('n1');
    assert.equal(second, null);
  });

  it('serializes concurrent history writes and detects job storage changes', async () => {
    await Promise.all(
      Array.from({ length: 15 }, (_, i) => addHistoryEntry({ filename: `f${i}.mp4`, title: `T${i}` }))
    );
    const hist = await getHistory();
    assert.equal(hist.length, 15);

    assert.equal(isJobStorageChange({ job_abc: {} }, 'local'), true);
    assert.equal(isJobStorageChange({ job_index: {} }, 'local'), true);
    assert.equal(isJobStorageChange({ dloader_settings: {} }, 'local'), false);
    assert.equal(isJobStorageChange({ job_abc: {} }, 'session'), false);

    // Ensure mutex recovers cleanly even after a throwing callback
    await assert.rejects(() => withStorageLock('err_scope', async () => { throw new Error('boom'); }));
    const afterErr = await withStorageLock('err_scope', async () => 'recovered');
    assert.equal(afterErr, 'recovered');
  });
});
