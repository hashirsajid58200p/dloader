// @ts-check
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

function installMockHostEnv({ respondToPing = true } = {}) {
  /** @type {Map<string, any>} */
  const sessionStore = new Map();
  let offscreenCreates = 0;
  let offscreenCloses = 0;
  let hasDoc = false;
  let pingAlive = respondToPing;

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
    runtime: {
      getURL: (p) => `chrome-extension://testid/${p}`,
      async getContexts() {
        return hasDoc ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : [];
      },
      async sendMessage(msg) {
        if (msg?.target === 'engine_host' && msg?.action === 'HOST_PING') {
          if (pingAlive && hasDoc) {
            return { ok: true, hostId: 'host_1', hostKind: 'offscreen', workerAlive: true, activeJobIds: [], ts: Date.now() };
          }
          throw new Error('Receiving end does not exist');
        }
        return { ok: true };
      }
    },
    offscreen: {
      async createDocument() {
        offscreenCreates++;
        hasDoc = true;
        pingAlive = true;
      },
      async closeDocument() {
        offscreenCloses++;
        hasDoc = false;
      }
    }
  };

  return {
    getCounts: () => ({ offscreenCreates, offscreenCloses, hasDoc }),
    killHost: () => { pingAlive = false; }
  };
}

const {
  ensureEngineHost,
  getHostHeartbeatState,
  isHeartbeatFresh,
  recordHostHeartbeat
} = await import('../src/background/host-manager.js');

describe('engine host supervisor & heartbeat freshness', () => {
  beforeEach(() => {
    installMockHostEnv();
  });

  it('correctly classifies fresh vs stale heartbeats', async () => {
    const now = Date.now();
    await recordHostHeartbeat({ hostId: 'h1', hostKind: 'offscreen', workerAlive: true, activeJobIds: ['j1'], ts: now });
    const state = await getHostHeartbeatState();
    assert.equal(isHeartbeatFresh(state, now + 4000), true);
    assert.equal(isHeartbeatFresh(state, now + 20000), false);
    // Host tab can answer ping while the worker is still booting — still fresh.
    assert.equal(isHeartbeatFresh({ ...state, workerAlive: false }, now + 1000), true);
    assert.equal(isHeartbeatFresh(null, now), false);
  });

  it('spawns Chrome offscreen host when missing and respawns when forced after death', async () => {
    const env = installMockHostEnv({ respondToPing: false });
    let respawnCallbacks = 0;

    const ok = await ensureEngineHost({ onRespawn: () => { respawnCallbacks++; } });
    assert.equal(ok, true);
    assert.equal(env.getCounts().offscreenCreates, 1);
    assert.equal(respawnCallbacks, 1);

    // Subsequent ensure while healthy should reuse existing host without recreating
    const ok2 = await ensureEngineHost({ onRespawn: () => { respawnCallbacks++; } });
    assert.equal(ok2, true);
    assert.equal(env.getCounts().offscreenCreates, 1);
    assert.equal(respawnCallbacks, 1);

    // Simulate dead host + forced respawn -> closes stale doc, creates new one, triggers recovery callback
    env.killHost();
    const ok3 = await ensureEngineHost({ forceRespawn: true, onRespawn: () => { respawnCallbacks++; } });
    assert.equal(ok3, true);
    assert.equal(env.getCounts().offscreenCloses, 1);
    assert.equal(env.getCounts().offscreenCreates, 2);
    assert.equal(respawnCallbacks, 2);
  });

  it('does not deadlock when onRespawn calls ensureEngineHost re-entrantly', async () => {
    installMockHostEnv({ respondToPing: false });
    let nestedOk = false;
    const ok = await ensureEngineHost({
      onRespawn: async () => {
        nestedOk = await ensureEngineHost();
      }
    });
    assert.equal(ok, true);
    assert.equal(nestedOk, true);
  });
});
