// @ts-check
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestServer } from '../tools/testserver/index.mjs';
import { resignSignedUrl, refreshJobUrl } from '../src/background/url-refresh.js';

describe('url refresh (testserver signed URLs)', () => {
  /** @type {any} */
  let server;
  /** @type {string} */
  let baseUrl = '';

  before(async () => {
    server = createTestServer({ port: 0 });
    const started = await server.start();
    baseUrl = started.baseUrl;
    server.setPathConfig('/files/refresh.mp4', {
      mode: 'expire',
      size: 64 * 1024,
      seed: 'refresh-phase5',
      expireStatus: 403
    });
  });

  after(async () => {
    if (server) await server.stop();
  });

  it('re-signs an expired URL via /__control/sign', async () => {
    const shortLived = server.signUrl('/files/refresh.mp4', 50);
    const full = `${baseUrl}${shortLived}`;
    await new Promise((r) => setTimeout(r, 80));
    const expired = await fetch(`${full}&mode=expire&size=65536`);
    assert.equal(expired.status, 403);

    const resigned = await resignSignedUrl(full, 60000);
    assert.ok(resigned);
    assert.match(resigned, /token=/);
    assert.match(resigned, /exp=/);
    const ok = await fetch(`${resigned}&mode=expire&size=65536`);
    assert.equal(ok.status, 200);
  });

  it('refreshJobUrl updates signed_direct jobs without restart when validators match', async () => {
    const signed = `${baseUrl}${server.signUrl('/files/refresh.mp4', 80)}`;
    await new Promise((r) => setTimeout(r, 100));

    const job = {
      protocol: 'direct',
      format: { url: signed, protocol: 'direct', ext: 'mp4', height: 0 },
      sourceDescriptor: {
        url: signed,
        extractor: 'signed_direct',
        headers: {},
        formatSelection: { protocol: 'direct', ext: 'mp4' },
        params: { signedPath: '/files/refresh.mp4', signedOrigin: baseUrl }
      },
      validators: null
    };

    const result = await refreshJobUrl(job);
    assert.equal(result.ok, true);
    assert.equal(result.restartRequired, false);
    assert.ok(result.newUrl);
    assert.notEqual(result.newUrl, signed);
    const probe = await fetch(`${result.newUrl}&mode=expire&size=65536`);
    assert.equal(probe.status, 200);
  });
});
