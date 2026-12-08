// @ts-check
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createTestServer } from './index.mjs';
import { computeDeterministicSha256 } from './generator.mjs';
import { createChaosProxy } from '../chaos/proxy.mjs';

async function main() {
  const ts = createTestServer({ port: 0 });
  const proxy = createChaosProxy({ port: 0, blockedPorts: [47921] });
  const { baseUrl } = await ts.start();
  await proxy.start();

  try {
    // 1. Deterministic 4 GB virtual seek test (verifies O(1) seek at >2 GB offset without RAM blowup)
    const fourGb = 4 * 1024 * 1024 * 1024;
    const highRangeResp = await fetch(`${baseUrl}/files/huge.mp4?size=${fourGb}`, {
      headers: { Range: `bytes=${fourGb - 4096}-${fourGb - 1}` }
    });
    assert.equal(highRangeResp.status, 206);
    assert.equal(highRangeResp.headers.get('content-range'), `bytes ${fourGb - 4096}-${fourGb - 1}/${fourGb}`);
    assert.equal((await highRangeResp.arrayBuffer()).byteLength, 4096);

    // 2. Range stitch SHA-256 matches full deterministic SHA-256 (5 MB)
    const size = 5 * 1024 * 1024;
    const fullSha = await computeDeterministicSha256('/files/five.mp4:v1', size);
    const mid = 2 * 1024 * 1024 + 13; // intentionally non-16-byte-aligned offset!
    const r1 = await fetch(`${baseUrl}/files/five.mp4?size=${size}`, { headers: { Range: `bytes=0-${mid - 1}` } });
    const r2 = await fetch(`${baseUrl}/files/five.mp4?size=${size}`, {
      headers: { Range: `bytes=${mid}-${size - 1}`, 'If-Range': r1.headers.get('etag') || '' }
    });
    assert.equal(r1.status, 206);
    assert.equal(r2.status, 206);
    const stitched = crypto.createHash('sha256')
      .update(Buffer.from(await r1.arrayBuffer()))
      .update(Buffer.from(await r2.arrayBuffer()))
      .digest('hex');
    assert.equal(stitched, fullSha, 'Non-16-byte-aligned Range stitch must match full SHA-256');

    // 3. No-range mode returns 200
    const nr = await fetch(`${baseUrl}/files/nr.mp4?mode=no-range&size=65536`, { headers: { Range: 'bytes=0-1023' } });
    assert.equal(nr.status, 200);
    assert.equal(nr.headers.get('accept-ranges'), 'none');

    // 4. Slow bandwidth cap
    const tSlow = Date.now();
    const sl = await fetch(`${baseUrl}/files/slow.mp4?mode=slow&bps=262144&size=131072`);
    assert.equal(sl.status, 200);
    await sl.arrayBuffer();
    assert.ok(Date.now() - tSlow >= 350, 'Slow mode throttled transfer');

    // 5. Drop RST & Truncate
    let dropped = false;
    try {
      const d = await fetch(`${baseUrl}/files/drop.mp4?mode=drop&dropKind=rst&dropAt=16384&size=131072`);
      const b = await d.arrayBuffer();
      if (b.byteLength < 131072) dropped = true;
    } catch {
      dropped = true;
    }
    assert.equal(dropped, true, 'Drop mode aborted transfer');

    // 6. Stall mode (aborted by client timeout)
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 400);
    let stalled = false;
    try {
      const st = await fetch(`${baseUrl}/files/stall.mp4?mode=stall&stallAfterBytes=16384&stallMs=5000&size=131072`, { signal: ac.signal });
      await st.arrayBuffer();
    } catch {
      stalled = true;
    } finally {
      clearTimeout(timer);
    }
    assert.equal(stalled, true, 'Stall mode hung until client aborted');

    // 7. Signed URL expire
    const signed = ts.signUrl('/files/exp.mp4', 120);
    assert.equal((await fetch(`${baseUrl}${signed}&mode=expire&size=16384`)).status, 200);
    await new Promise((r) => setTimeout(r, 180));
    assert.equal((await fetch(`${baseUrl}${signed}&mode=expire&size=16384`)).status, 403);

    // 8. ETag change + If-Range
    const ec1 = await fetch(`${baseUrl}/files/ec.mp4?mode=etag-change&changeAfterRequests=1&size=16384`);
    const etag1 = ec1.headers.get('etag') || '';
    await ec1.arrayBuffer();
    const ec2 = await fetch(`${baseUrl}/files/ec.mp4?mode=etag-change&changeAfterRequests=1&size=16384`, {
      headers: { Range: 'bytes=8192-16383', 'If-Range': etag1 }
    });
    assert.notEqual(ec2.headers.get('etag'), etag1);
    assert.equal(ec2.status, 200);

    // 9. Throttle 429/503 with Retry-After
    const th1 = await fetch(`${baseUrl}/files/th.mp4?mode=throttle&throttleStatus=503&throttleLimit=1&retryAfterSec=2&size=16384`);
    assert.equal(th1.status, 503);
    assert.equal(th1.headers.get('retry-after'), '2');
    assert.equal((await fetch(`${baseUrl}/files/th.mp4?mode=throttle&throttleStatus=503&throttleLimit=1&retryAfterSec=2&size=16384`)).status, 200);

    // 10. HLS variants + AES-128 decryption verification
    for (const v of ['vod', 'aes128', 'fmp4', 'byterange']) {
      const m = await (await fetch(`${baseUrl}/hls/${v}/media.m3u8?segmentCount=3&segmentPackets=16`)).text();
      assert.ok(m.includes('#EXTM3U') && m.includes('#EXT-X-ENDLIST'));
    }
    const expHls = await (await fetch(`${baseUrl}/hls/aes128/expected.json?segmentCount=3&segmentPackets=16`)).json();
    const key = Buffer.from(await (await fetch(`${baseUrl}/hls/aes128/key.bin`)).arrayBuffer());
    const decHash = crypto.createHash('sha256');
    for (let i = 0; i < 3; i++) {
      const enc = Buffer.from(await (await fetch(`${baseUrl}/hls/aes128/seg-${i}.ts?segmentCount=3&segmentPackets=16`)).arrayBuffer());
      const iv = Buffer.alloc(16);
      iv.writeUInt32BE(i, 12);
      const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
      decHash.update(Buffer.concat([decipher.update(enc), decipher.final()]));
    }
    assert.equal(decHash.digest('hex'), expHls.sha256, 'AES-128 HLS decryption matches expected SHA-256');

    // 11. DASH BaseURL & SegmentTemplate
    const dashBase = await (await fetch(`${baseUrl}/dash/baseurl/manifest.mpd`)).text();
    assert.ok(dashBase.includes('<BaseURL>video-720p.mp4</BaseURL>'));
    const dashTpl = await (await fetch(`${baseUrl}/dash/template/manifest.mpd`)).text();
    assert.ok(dashTpl.includes('SegmentTemplate') && dashTpl.includes('$Number$'));

    console.log('testserver + AES-128 + 4GB seek self-tests: ALL 11 PASSED');
  } finally {
    await proxy.stop();
    await ts.stop();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
