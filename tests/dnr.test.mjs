// @ts-check
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

/**
 * Mock chrome.storage.session + chrome.declarativeNetRequest to verify
 * rule ID allocation avoids collisions across simulated SW restarts and cleans up persisted rules.
 */
function installMockDnr() {
  /** @type {Map<string, any>} */
  const sessionStore = new Map();
  /** @type {Map<number, any>} */
  const liveRules = new Map();

  // @ts-ignore test mock
  globalThis.chrome = {
    storage: {
      local: { async get() { return {}; }, async set() {}, async remove() {} },
      session: {
        async get(keys) {
          /** @type {Record<string, any>} */
          const out = {};
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) {
            if (sessionStore.has(k)) out[k] = structuredClone(sessionStore.get(k));
          }
          return out;
        },
        async set(items) {
          for (const [k, v] of Object.entries(items)) sessionStore.set(k, structuredClone(v));
        },
        async remove(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) sessionStore.delete(k);
        }
      },
      onChanged: { addListener() {}, removeListener() {} }
    },
    declarativeNetRequest: {
      async getSessionRules() {
        return Array.from(liveRules.values());
      },
      async updateSessionRules({ removeRuleIds = [], addRules = [] }) {
        for (const id of removeRuleIds) liveRules.delete(id);
        for (const r of addRules) liveRules.set(r.id, r);
      }
    }
  };

  return { sessionStore, liveRules };
}

const { clearAllSessionRules, clearHeaderRules, registerHeaderRules } = await import('../src/background/dnr.js');

describe('DNR session rule manager (SW-restart safe)', () => {
  /** @type {{ sessionStore: Map<string, any>, liveRules: Map<number, any> }} */
  let env;

  beforeEach(() => {
    env = installMockDnr();
  });

  it('allocates non-colliding IDs even when pre-existing live rules occupy low IDs', async () => {
    // Simulate a live rule at 10000 left over from before an SW restart with wiped counter
    env.liveRules.set(10000, { id: 10000, action: {}, condition: {} });
    const ids1 = await registerHeaderRules('job_a', ['https://cdn.example.com/v.mp4'], { referer: 'https://example.com/' });
    assert.equal(ids1.length, 1);
    assert.notEqual(ids1[0], 10000);
    assert.ok(env.liveRules.has(10000), 'Existing rule 10000 must not be overwritten');
    assert.ok(env.liveRules.has(ids1[0]));

    const ids2 = await registerHeaderRules('job_b', ['https://cdn2.example.com/v.mp4'], { origin: 'https://example.com' });
    assert.equal(ids2.length, 1);
    assert.notEqual(ids2[0], ids1[0]);
  });

  it('clears persisted job rules accurately without relying on in-memory maps', async () => {
    const idsA = await registerHeaderRules('job_a', ['https://a.example.com/1.mp4'], { referer: 'https://a.example.com/' });
    const idsB = await registerHeaderRules('job_b', ['https://b.example.com/2.mp4'], { referer: 'https://b.example.com/' });
    assert.equal(env.liveRules.size, 2);

    await clearHeaderRules('job_a');
    assert.equal(env.liveRules.has(idsA[0]), false);
    assert.equal(env.liveRules.has(idsB[0]), true);

    await clearAllSessionRules();
    assert.equal(env.liveRules.size, 0);
  });

  it('re-registers header rules after a simulated browser restart cleared session rules', async () => {
    const urls = ['https://cdn.example.com/video.mp4'];
    const headers = { referer: 'https://example.com/watch', origin: 'https://example.com' };
    const first = await registerHeaderRules('job_resume', urls, headers);
    assert.equal(first.length, 1);
    assert.equal(env.liveRules.size, 1);

    // Browser restart: session rules vanish but we clear ownership map the same way bootstrap does
    await clearAllSessionRules();
    assert.equal(env.liveRules.size, 0);

    // Phase 5 resume path: clear then register again for the same job id
    await clearHeaderRules('job_resume');
    const second = await registerHeaderRules('job_resume', urls, headers);
    assert.equal(second.length, 1);
    assert.equal(env.liveRules.size, 1);
    const rule = env.liveRules.get(second[0]);
    assert.ok(rule);
    assert.deepEqual(rule.condition.requestDomains, ['cdn.example.com']);
  });
});
