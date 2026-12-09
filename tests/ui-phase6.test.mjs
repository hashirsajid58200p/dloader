// @ts-check
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeJobError, shortErrorLabel } from '../src/shared/error-actions.js';
import {
  accumulatePersistedSample,
  decodeChunkMap,
  downsampleChunkStates,
  encodeChunkMap,
  pushSpeedSample
} from '../src/shared/speed-samples.js';

describe('typed error actions', () => {
  it('maps url_expired and validator_changed to refresh/restart actions', () => {
    const expired = describeJobError('url_expired');
    assert.equal(expired.primary, 'refresh');
    assert.match(expired.action, /Refresh/i);

    const changed = describeJobError('validator_changed');
    assert.equal(changed.primary, 'restart');
    assert.match(changed.reason, /ETag|size/i);

    assert.match(shortErrorLabel('network_offline'), /Network offline/i);
  });
});

describe('speed samples & chunk map encoding', () => {
  it('keeps a bounded live ring buffer', () => {
    /** @type {Array<{ t: number, bps: number }>} */
    let ring = [];
    for (let i = 0; i < 150; i++) {
      ring = pushSpeedSample(ring, { t: i * 1000, bps: i * 100 }, 120);
    }
    assert.equal(ring.length, 120);
    assert.equal(ring[0].t, 30 * 1000);
  });

  it('downsamples to ~1 sample / 5s for persistence', () => {
    /** @type {Array<{ t: number, bps: number }>} */
    let history = [];
    let acc = { lastPersistAt: 0, sumBps: 0, count: 0 };
    for (let i = 0; i < 12; i++) {
      const res = accumulatePersistedSample(history, 1000 + i * 1000, 1000 + i, acc);
      history = res.history;
      acc = res.acc;
    }
    assert.ok(history.length >= 2);
    assert.ok(history.length <= 3);
  });

  it('encodes/decodes chunk maps and downsamples long maps', () => {
    const encoded = encodeChunkMap([
      { state: 'done' },
      { state: 'downloading' },
      { state: 'pending' },
      { state: 'failed' },
      { state: 'unverified' }
    ]);
    assert.equal(encoded, 'dapfu');
    const decoded = decodeChunkMap(encoded);
    assert.deepEqual(decoded, ['done', 'downloading', 'empty', 'failed', 'retrying']);

    const long = Array.from({ length: 400 }, (_, i) => (i % 10 === 0 ? 'downloading' : 'done'));
    const compact = downsampleChunkStates(/** @type {any} */ (long), 40);
    assert.equal(compact.length, 40);
    assert.ok(compact.includes('downloading') || compact.includes('done'));
  });
});
