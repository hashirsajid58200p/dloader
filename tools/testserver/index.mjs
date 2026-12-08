// @ts-check
import http from 'node:http';
import crypto from 'node:crypto';
import {
  computeDeterministicSha256,
  createDeterministicStream,
  encryptHlsAes128,
  generateFmp4Buffer,
  generateTsSegment
} from './generator.mjs';

const SIGN_SECRET = 'dloader-testserver-local-secret';
const AES_KEY_16 = Buffer.from('00112233445566778899aabbccddeeff', 'hex');

/**
 * @typedef {Object} PathFaultConfig
 * @property {'range' | 'no-range' | 'drop' | 'slow' | 'stall' | 'expire' | 'etag-change' | 'throttle'} [mode]
 * @property {number} [size]               Virtual file size in bytes (5 MB to 4 GB, or smaller for unit tests)
 * @property {string} [seed]               Deterministic content seed
 * @property {number} [version]            Mutable version counter (incremented on etag-change)
 * @property {number} [dropAt]             Exact byte offset to drop/truncate; if omitted picks random byte in [10%, 80%]
 * @property {'rst' | 'truncate'} [dropKind] Drop behavior: abrupt TCP RST or early FIN truncate
 * @property {number} [dropLimit]          Max times to inject drop (default Infinity; e.g. 1 drops only first attempt)
 * @property {number} [bps]                Bandwidth cap in bytes/sec for `slow` mode (default 256 KB/s)
 * @property {number} [stallAfterBytes]    Bytes to send before stalling (default 256 KB)
 * @property {number} [stallMs]            How long to stall before closing (default 60000 ms)
 * @property {number} [stallLimit]         Max times to inject stall (default Infinity)
 * @property {number} [expireStatus]       403 or 410 when token expired (default 403)
 * @property {number} [changeAfterRequests] For `etag-change`, mutate seed/ETag after N requests (default 1)
 * @property {number} [changeAfterBytes]   For `etag-change`, mutate after N bytes sent
 * @property {number} [throttleStatus]     429 or 503 (default 429)
 * @property {number} [retryAfterSec]      Retry-After header value in seconds (default 2)
 * @property {number} [throttleLimit]      Max requests to throttle before succeeding (default 2)
 * @property {number} [faultSegment]       Specific 0-based HLS/DASH segment index to fault (if omitted, applies to any matching segment)
 * @property {number} [segmentCount]       Number of HLS/DASH segments (default 12)
 * @property {number} [segmentPackets]     MPEG-TS packets per HLS segment (default 512 => ~96 KB)
 */

/**
 * Parse single HTTP byte Range header: `bytes=start-end` | `bytes=start-` | `bytes=-suffix`
 * @param {string | undefined} header
 * @param {number} totalSize
 * @returns {{ start: number, end: number } | 'unsatisfiable' | null}
 */
export function parseRangeHeader(header, totalSize) {
  if (!header || !header.startsWith('bytes=')) return null;
  const spec = header.slice('bytes='.length).split(',')[0].trim();
  const dash = spec.indexOf('-');
  if (dash === -1) return 'unsatisfiable';
  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();

  if (startStr === '' && endStr === '') return 'unsatisfiable';
  if (startStr === '') {
    const suffix = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'unsatisfiable';
    const start = Math.max(0, totalSize - suffix);
    return { start, end: totalSize - 1 };
  }
  const start = Number.parseInt(startStr, 10);
  const end = endStr === '' ? totalSize - 1 : Number.parseInt(endStr, 10);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || end < start) {
    return 'unsatisfiable';
  }
  return { start, end: Math.min(end, totalSize - 1) };
}

/**
 * Sign a path + expiration timestamp.
 * @param {string} pathname
 * @param {number} expMs
 * @returns {string}
 */
export function signToken(pathname, expMs) {
  return crypto
    .createHmac('sha256', SIGN_SECRET)
    .update(`${pathname}:${expMs}`)
    .digest('hex')
    .slice(0, 24);
}

/**
 * Build a deterministic strong ETag from seed, version, and size.
 * @param {string} seed
 * @param {number} version
 * @param {number} size
 * @returns {string}
 */
export function buildEtag(seed, version, size) {
  const hash = crypto.createHash('sha256').update(`${seed}:v${version}:${size}`).digest('hex').slice(0, 16);
  return `"${hash}"`;
}

/**
 * Read JSON body from an IncomingMessage.
 * @param {http.IncomingMessage} req
 * @returns {Promise<Record<string, any>>}
 */
async function readJsonBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Parse per-request fault overrides from URL searchParams.
 * @param {URLSearchParams} sp
 * @returns {PathFaultConfig}
 */
function parseQueryConfig(sp) {
  /** @type {PathFaultConfig} */
  const cfg = {};
  const mode = sp.get('mode');
  if (mode) cfg.mode = /** @type {PathFaultConfig['mode']} */ (mode);
  const numFields = [
    'size', 'dropAt', 'dropLimit', 'bps', 'stallAfterBytes', 'stallMs', 'stallLimit',
    'expireStatus', 'changeAfterRequests', 'changeAfterBytes', 'throttleStatus',
    'retryAfterSec', 'throttleLimit', 'faultSegment', 'segmentCount', 'segmentPackets'
  ];
  for (const k of numFields) {
    const raw = sp.get(k);
    if (raw !== null && raw !== '') {
      const n = Number(raw);
      if (Number.isFinite(n)) {
        // @ts-ignore dynamic numeric copy
        cfg[k] = n;
      }
    }
  }
  const seed = sp.get('seed');
  if (seed) cfg.seed = seed;
  const dropKind = sp.get('dropKind');
  if (dropKind === 'rst' || dropKind === 'truncate') cfg.dropKind = dropKind;
  return cfg;
}

/**
 * Create a fault-injecting deterministic HTTP/HLS/DASH test server.
 * @param {{ host?: string, port?: number }} [opts]
 */
export function createTestServer(opts = {}) {
  const host = opts.host || '127.0.0.1';
  const requestedPort = opts.port ?? 0;

  /** @type {Map<string, PathFaultConfig>} */
  const pathConfigs = new Map();
  /** @type {Map<string, { requests: number, bytesSent: number, drops: number, stalls: number, throttles: number, version: number }>} */
  const pathCounters = new Map();

  const stats = {
    totalBytesSent: 0,
    liveBytesSent: 0,
    startedRequests: 0,
    requestCount: 0,
    /** @type {Array<{ ts: number, method: string, path: string, range: string, status: number, bytesSent: number, fault: string }>} */
    requests: []
  };

  /** @type {Set<import('node:net').Socket>} */
  const openSockets = new Set();

  function getCounter(key) {
    let c = pathCounters.get(key);
    if (!c) {
      c = { requests: 0, bytesSent: 0, drops: 0, stalls: 0, throttles: 0, version: 1 };
      pathCounters.set(key, c);
    }
    return c;
  }

  /**
   * @param {string} pathname
   * @param {PathFaultConfig} config
   */
  function setPathConfig(pathname, config) {
    pathConfigs.set(pathname, { ...(pathConfigs.get(pathname) || {}), ...config });
  }

  function resetAll() {
    pathConfigs.clear();
    pathCounters.clear();
    stats.totalBytesSent = 0;
    stats.liveBytesSent = 0;
    stats.startedRequests = 0;
    stats.requestCount = 0;
    stats.requests = [];
  }

  function resetStats() {
    pathCounters.clear();
    stats.totalBytesSent = 0;
    stats.liveBytesSent = 0;
    stats.startedRequests = 0;
    stats.requestCount = 0;
    stats.requests = [];
  }

  function recordRequest(method, path, range, status, bytesSent, fault = '') {
    stats.requestCount++;
    stats.totalBytesSent += bytesSent;
    stats.requests.push({
      ts: Date.now(),
      method,
      path,
      range: range || '',
      status,
      bytesSent,
      fault
    });
    if (stats.requests.length > 2000) stats.requests.shift();
  }

  /**
   * Compute expected concatenated SHA-256 for an HLS variant (plaintext decrypted payload).
   * @param {'vod' | 'aes128' | 'fmp4' | 'byterange'} variant
   * @param {PathFaultConfig} cfg
   */
  function computeHlsExpectedSha256(variant, cfg) {
    const count = cfg.segmentCount || 12;
    const packets = cfg.segmentPackets || 512;
    const baseSeed = cfg.seed || `hls-${variant}`;
    const hash = crypto.createHash('sha256');
    if (variant === 'fmp4') {
      hash.update(generateFmp4Buffer(`${baseSeed}:init`, 4096, 'ftyp'));
      for (let i = 0; i < count; i++) {
        hash.update(generateFmp4Buffer(`${baseSeed}:seg:${i}`, packets * 188, 'moof'));
      }
    } else {
      for (let i = 0; i < count; i++) {
        hash.update(generateTsSegment(`${baseSeed}:seg:${i}`, packets));
      }
    }
    return hash.digest('hex');
  }

  /**
   * Stream a byte slice (from either a Buffer or a deterministic Readable) with fault injection:
   * slow (bandwidth cap), drop (TCP RST or truncate), stall.
   * @param {http.IncomingMessage} req
   * @param {http.ServerResponse} res
   * @param {() => import('node:stream').Readable} makeStream
   * @param {number} contentLength
   * @param {PathFaultConfig} cfg
   * @param {{ requests: number, bytesSent: number, drops: number, stalls: number, throttles: number, version: number }} counter
   * @param {string} reqPath
   * @param {number} statusCode
   */
  function streamWithFaults(req, res, makeStream, contentLength, cfg, counter, reqPath, statusCode) {
    const mode = cfg.mode || 'range';
    let bytesSent = 0;
    let faultTriggered = '';
    let finished = false;
    stats.startedRequests++;

    const shouldDrop = mode === 'drop' && counter.drops < (cfg.dropLimit ?? Infinity);
    const shouldStall = mode === 'stall' && counter.stalls < (cfg.stallLimit ?? Infinity);
    const dropAt = shouldDrop
      ? (cfg.dropAt != null
        ? Math.max(1, Math.min(contentLength - 1, cfg.dropAt))
        : Math.max(1, Math.floor(contentLength * (0.15 + Math.random() * 0.55))))
      : Infinity;
    const stallAt = shouldStall
      ? Math.max(1, Math.min(contentLength - 1, cfg.stallAfterBytes ?? Math.min(262144, Math.floor(contentLength / 2))))
      : Infinity;
    const bps = cfg.bps ? Math.max(4096, cfg.bps) : (mode === 'slow' ? 256 * 1024 : 0);

    if (shouldDrop) counter.drops++;
    if (shouldStall) counter.stalls++;

    const src = makeStream();
    const startTs = Date.now();
    /** @type {NodeJS.Timeout | null} */
    let activeTimer = null;

    function cleanup(faultLabel = '') {
      if (finished) return;
      finished = true;
      if (activeTimer) clearTimeout(activeTimer);
      src.destroy();
      counter.bytesSent += bytesSent;
      recordRequest(req.method || 'GET', reqPath, String(req.headers.range || ''), statusCode, bytesSent, faultLabel || faultTriggered);
    }

    req.on('close', () => cleanup());
    res.on('error', () => cleanup('res_error'));

    src.on('data', (chunk) => {
      if (finished) return;
      /** @type {Buffer} */
      let buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);

      // Drop mid-body
      if (shouldDrop && bytesSent + buf.length >= dropAt) {
        const allow = Math.max(0, dropAt - bytesSent);
        if (allow > 0) {
          res.write(buf.subarray(0, allow));
          bytesSent += allow;
          stats.liveBytesSent += allow;
        }
        faultTriggered = cfg.dropKind === 'truncate' ? 'drop_truncate' : 'drop_rst';
        src.pause();
        if (cfg.dropKind === 'truncate') {
          res.end();
        } else {
          const sock = res.socket;
          if (sock && typeof sock.resetAndDestroy === 'function') {
            sock.resetAndDestroy();
          } else {
            sock?.destroy();
          }
        }
        cleanup(faultTriggered);
        return;
      }

      // Stall mid-body
      if (shouldStall && bytesSent + buf.length >= stallAt) {
        const allow = Math.max(0, stallAt - bytesSent);
        if (allow > 0) {
          res.write(buf.subarray(0, allow));
          bytesSent += allow;
          stats.liveBytesSent += allow;
        }
        faultTriggered = 'stall';
        src.pause();
        const stallMs = cfg.stallMs ?? 60000;
        activeTimer = setTimeout(() => {
          if (!finished) {
            res.socket?.destroy();
            cleanup('stall_timeout');
          }
        }, stallMs);
        return;
      }

      const ok = res.write(buf);
      bytesSent += buf.length;
      stats.liveBytesSent += buf.length;

      // ETag mutation trigger based on bytes sent
      if (mode === 'etag-change' && cfg.changeAfterBytes && counter.bytesSent + bytesSent >= cfg.changeAfterBytes && counter.version === 1) {
        counter.version = 2;
      }

      if (bps > 0) {
        const expectedMs = (bytesSent / bps) * 1000;
        const elapsedMs = Date.now() - startTs;
        const delayMs = expectedMs - elapsedMs;
        if (delayMs > 5) {
          src.pause();
          activeTimer = setTimeout(() => {
            if (!finished) src.resume();
          }, delayMs);
          return;
        }
      }

      if (!ok) {
        src.pause();
        res.once('drain', () => {
          if (!finished) src.resume();
        });
      }
    });

    src.on('end', () => {
      if (finished) return;
      if (bps > 0) {
        const expectedMs = (bytesSent / bps) * 1000;
        const delayMs = expectedMs - (Date.now() - startTs);
        if (delayMs > 5) {
          activeTimer = setTimeout(() => {
            if (!finished) {
              res.end();
              cleanup();
            }
          }, delayMs);
          return;
        }
      }
      res.end();
      cleanup();
    });

    src.on('error', () => {
      if (!finished) {
        res.socket?.destroy();
        cleanup('src_error');
      }
    });
  }

  /**
   * Serve a deterministic file or buffer with full Range / If-Range / ETag / Throttle / Expire support.
   * @param {http.IncomingMessage} req
   * @param {http.ServerResponse} res
   * @param {URL} parsedUrl
   * @param {PathFaultConfig} cfg
   * @param {string} contentType
   * @param {Buffer | null} [fixedBuffer]
   */
  function serveMediaResource(req, res, parsedUrl, cfg, contentType, fixedBuffer = null) {
    const pathname = parsedUrl.pathname;
    const counterKey = cfg.seed ? `${pathname}:${cfg.seed}` : pathname;
    const counter = getCounter(counterKey);
    counter.requests++;

    const mode = cfg.mode || 'range';

    // 1. Expiring signed URL check
    if (mode === 'expire' || parsedUrl.searchParams.has('exp')) {
      const exp = Number(parsedUrl.searchParams.get('exp') || 0);
      const token = parsedUrl.searchParams.get('token') || '';
      const validSig = token && exp > 0 && token === signToken(pathname, exp);
      const expired = !validSig || Date.now() > exp;
      if (expired) {
        const code = cfg.expireStatus === 410 ? 410 : 403;
        res.writeHead(code, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
        res.end(code === 410 ? 'Gone: URL expired' : 'Forbidden: URL token expired');
        recordRequest(req.method || 'GET', pathname, String(req.headers.range || ''), code, 0, 'url_expired');
        return;
      }
    }

    // 2. Throttle 429 / 503 with Retry-After
    if (mode === 'throttle' && counter.throttles < (cfg.throttleLimit ?? 2)) {
      counter.throttles++;
      const code = cfg.throttleStatus === 503 ? 503 : 429;
      const retryAfter = String(cfg.retryAfterSec ?? 2);
      res.writeHead(code, {
        'Content-Type': 'text/plain',
        'Retry-After': retryAfter,
        'Access-Control-Allow-Origin': '*'
      });
      res.end(`Throttled (${code}), retry after ${retryAfter}s`);
      recordRequest(req.method || 'GET', pathname, String(req.headers.range || ''), code, 0, `throttle_${code}`);
      return;
    }

    // 3. ETag mutation mid-download
    if (mode === 'etag-change') {
      const triggerReq = cfg.changeAfterRequests ?? 1;
      if (counter.requests > triggerReq && counter.version === 1) {
        counter.version = 2;
      }
    }

    const totalSize = fixedBuffer ? fixedBuffer.length : Math.max(1024, cfg.size || 5 * 1024 * 1024);
    const baseSeed = cfg.seed || pathname;
    const effectiveSeed = `${baseSeed}:v${counter.version}`;
    const etag = buildEtag(baseSeed, counter.version, totalSize);
    const lastModified = new Date(Date.UTC(2026, 0, counter.version, 0, 0, 0)).toUTCString();

    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
    const ifRange = typeof req.headers['if-range'] === 'string' ? req.headers['if-range'].trim() : '';

    /** @type {Record<string, string>} */
    const commonHeaders = {
      'Content-Type': contentType,
      'ETag': etag,
      'Last-Modified': lastModified,
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, ETag, Last-Modified'
    };

    const rangeSupported = mode !== 'no-range';
    commonHeaders['Accept-Ranges'] = rangeSupported ? 'bytes' : 'none';

    let start = 0;
    let end = totalSize - 1;
    let statusCode = 200;

    if (rangeSupported && rangeHeader) {
      const ifRangeMatches = !ifRange || ifRange === etag || ifRange === lastModified;
      if (ifRangeMatches) {
        const parsedRange = parseRangeHeader(rangeHeader, totalSize);
        if (parsedRange === 'unsatisfiable') {
          res.writeHead(416, { ...commonHeaders, 'Content-Range': `bytes */${totalSize}` });
          res.end();
          recordRequest(req.method || 'GET', pathname, rangeHeader, 416, 0, 'range_unsatisfiable');
          return;
        }
        if (parsedRange) {
          start = parsedRange.start;
          end = parsedRange.end;
          statusCode = 206;
          commonHeaders['Content-Range'] = `bytes ${start}-${end}/${totalSize}`;
        }
      }
    }

    const sliceLength = end - start + 1;
    commonHeaders['Content-Length'] = String(sliceLength);

    res.writeHead(statusCode, commonHeaders);
    if (req.method === 'HEAD') {
      res.end();
      recordRequest('HEAD', pathname, rangeHeader || '', statusCode, 0, '');
      return;
    }

    const makeStream = () => {
      if (fixedBuffer) {
        const sub = fixedBuffer.subarray(start, end + 1);
        const { Readable } = requireStream();
        let pos = 0;
        return new Readable({
          read() {
            if (pos >= sub.length) {
              this.push(null);
              return;
            }
            const next = sub.subarray(pos, Math.min(sub.length, pos + 64 * 1024));
            pos += next.length;
            this.push(next);
          }
        });
      }
      const slowChunk = cfg.bps
        ? Math.max(4096, Math.min(64 * 1024, Math.floor(cfg.bps / 8)))
        : 64 * 1024;
      return createDeterministicStream(effectiveSeed, start, end, { chunkSize: slowChunk });
    };

    streamWithFaults(req, res, makeStream, sliceLength, cfg, counter, pathname, statusCode);
  }

  /** @type {typeof import('node:stream') | null} */
  let streamMod = null;
  function requireStream() {
    if (!streamMod) {
      // Lazy helper using existing Readable prototype from generator
      const probe = createDeterministicStream('probe', 0, 0);
      streamMod = /** @type {any} */ ({ Readable: probe.constructor });
      probe.destroy();
    }
    return streamMod;
  }

  const server = http.createServer(async (req, res) => {
    const rawUrl = req.url || '/';
    const parsedUrl = new URL(rawUrl, `http://${host}`);
    const pathname = parsedUrl.pathname;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, If-Range, Content-Type'
      });
      res.end();
      return;
    }

    // ----- Control & Inspection Endpoints -----
    if (pathname === '/__health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === '/__stats' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        totalBytesSent: stats.totalBytesSent,
        requestCount: stats.requestCount,
        requests: stats.requests
      }));
      return;
    }

    if (pathname === '/__stats/reset' && req.method === 'POST') {
      resetStats();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === '/__control/config' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (body.reset) resetAll();
        if (body.path && body.config) {
          setPathConfig(body.path, body.config);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: String(err) }));
      }
      return;
    }

    if (pathname === '/__control/mutate' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const targetPath = body.path || '/files/test.mp4';
      const seed = body.seed || targetPath;
      const counterKey = `${targetPath}:${seed}`;
      const c = getCounter(counterKey);
      c.version += 1;
      const c2 = getCounter(targetPath);
      c2.version += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, version: c.version }));
      return;
    }

    if (pathname === '/__control/sign' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const targetPath = body.path || '/files/expiring.mp4';
      const ttlMs = Number(body.ttlMs || 5000);
      const exp = Date.now() + ttlMs;
      const token = signToken(targetPath, exp);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, path: targetPath, exp, token, query: `token=${token}&exp=${exp}` }));
      return;
    }

    if (pathname === '/__meta/sha256') {
      const targetPath = parsedUrl.searchParams.get('path') || '/files/test.mp4';
      const cfg = { ...(pathConfigs.get(targetPath) || {}), ...parseQueryConfig(parsedUrl.searchParams) };
      const size = Math.max(1024, cfg.size || 5 * 1024 * 1024);
      const version = Number(parsedUrl.searchParams.get('version') || 1);
      const seed = `${cfg.seed || targetPath}:v${version}`;
      const sha256 = await computeDeterministicSha256(seed, size);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, path: targetPath, size, version, sha256 }));
      return;
    }

    // ----- Test HTML Player Page (triggers extension sniffer & content script organically) -----
    if (pathname === '/player') {
      const src = parsedUrl.searchParams.get('src') || '/files/test.mp4';
      const type = parsedUrl.searchParams.get('type') || 'direct';
      const title = parsedUrl.searchParams.get('title') || 'Chaos Test Video';
      const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${title.replace(/[<>&"]/g, '')}</title>
</head>
<body style="margin:0;background:#111;color:#eee;font-family:sans-serif;padding:24px;">
  <h1>${title.replace(/[<>&"]/g, '')}</h1>
  <video id="test-video" width="640" height="360" controls muted ${type === 'direct' ? `src="${src.replace(/"/g, '&quot;')}"` : ''}></video>
  <script>
    const type = ${JSON.stringify(type)};
    const src = ${JSON.stringify(src)};
    if (type === 'hls' || type === 'dash') {
      fetch(src).then(r => r.text()).catch(() => {});
    }
  </script>
</body>
</html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    // ----- Direct Large Deterministic Files: /files/<name> -----
    if (pathname.startsWith('/files/')) {
      const cfg = { ...(pathConfigs.get(pathname) || {}), ...parseQueryConfig(parsedUrl.searchParams) };
      const ct = pathname.endsWith('.mp4')
        ? 'video/mp4'
        : pathname.endsWith('.webm')
          ? 'video/webm'
          : pathname.endsWith('.m4a')
            ? 'audio/mp4'
            : 'application/octet-stream';
      serveMediaResource(req, res, parsedUrl, cfg, ct, null);
      return;
    }

    // ----- HLS Playlists & Segments: /hls/<variant>/... -----
    // Variants: vod | aes128 | fmp4 | byterange
    const hlsMatch = /^\/hls\/(vod|aes128|fmp4|byterange)\/(.+)$/.exec(pathname);
    if (hlsMatch) {
      const variant = /** @type {'vod' | 'aes128' | 'fmp4' | 'byterange'} */ (hlsMatch[1]);
      const rest = hlsMatch[2];
      const basePrefix = `/hls/${variant}`;
      const baseCfg = { ...(pathConfigs.get(basePrefix) || {}), ...(pathConfigs.get(pathname) || {}), ...parseQueryConfig(parsedUrl.searchParams) };
      const segCount = baseCfg.segmentCount || 12;
      const segPackets = baseCfg.segmentPackets || 512;
      const baseSeed = baseCfg.seed || `hls-${variant}`;
      const qs = parsedUrl.search ? parsedUrl.search : '';

      if (rest === 'master.m3u8') {
        const body = [
          '#EXTM3U',
          '#EXT-X-VERSION:7',
          '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"',
          `media.m3u8${qs}`,
          '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=854x480,CODECS="avc1.4d401e,mp4a.40.2"',
          `media-480.m3u8${qs}`
        ].join('\n') + '\n';
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Access-Control-Allow-Origin': '*' });
        res.end(body);
        recordRequest(req.method || 'GET', pathname, '', 200, Buffer.byteLength(body), '');
        return;
      }

      if (rest === 'media.m3u8' || rest === 'media-480.m3u8') {
        const lines = [
          '#EXTM3U',
          '#EXT-X-VERSION:7',
          '#EXT-X-TARGETDURATION:4',
          '#EXT-X-MEDIA-SEQUENCE:0'
        ];
        if (variant === 'aes128') {
          lines.push('#EXT-X-KEY:METHOD=AES-128,URI="key.bin"');
        }
        if (variant === 'fmp4') {
          lines.push(`#EXT-X-MAP:URI="init.mp4${qs}"`);
        }
        const segSize = segPackets * 188;
        for (let i = 0; i < segCount; i++) {
          lines.push('#EXTINF:2.0,');
          if (variant === 'byterange') {
            lines.push(`#EXT-X-BYTERANGE:${segSize}@${i * segSize}`);
            lines.push(`combined.ts${qs}`);
          } else {
            const ext = variant === 'fmp4' ? 'm4s' : 'ts';
            lines.push(`seg-${i}.${ext}${qs}`);
          }
        }
        lines.push('#EXT-X-ENDLIST');
        const body = lines.join('\n') + '\n';
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Access-Control-Allow-Origin': '*' });
        res.end(body);
        recordRequest(req.method || 'GET', pathname, '', 200, Buffer.byteLength(body), '');
        return;
      }

      if (rest === 'key.bin') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(AES_KEY_16.length), 'Access-Control-Allow-Origin': '*' });
        res.end(AES_KEY_16);
        recordRequest(req.method || 'GET', pathname, '', 200, AES_KEY_16.length, '');
        return;
      }

      if (rest === 'init.mp4') {
        const initBuf = generateFmp4Buffer(`${baseSeed}:init`, 4096, 'ftyp');
        serveMediaResource(req, res, parsedUrl, { ...baseCfg, mode: 'range' }, 'video/mp4', initBuf);
        return;
      }

      if (rest === 'combined.ts') {
        const parts = [];
        for (let i = 0; i < segCount; i++) {
          parts.push(generateTsSegment(`${baseSeed}:seg:${i}`, segPackets));
        }
        const combined = Buffer.concat(parts);
        serveMediaResource(req, res, parsedUrl, baseCfg, 'video/mp2t', combined);
        return;
      }

      const segMatch = /^seg-(\d+)\.(ts|m4s)$/.exec(rest);
      if (segMatch) {
        const idx = Number.parseInt(segMatch[1], 10);
        const applyFault = baseCfg.faultSegment == null || baseCfg.faultSegment === idx;
        const segCfg = applyFault ? baseCfg : { ...baseCfg, mode: 'range' };
        let payload;
        if (variant === 'fmp4') {
          payload = generateFmp4Buffer(`${baseSeed}:seg:${idx}`, segPackets * 188, 'moof');
        } else {
          payload = generateTsSegment(`${baseSeed}:seg:${idx}`, segPackets);
          if (variant === 'aes128') {
            payload = encryptHlsAes128(payload, AES_KEY_16, idx);
          }
        }
        const ct = variant === 'fmp4' ? 'video/iso.segment' : 'video/mp2t';
        serveMediaResource(req, res, parsedUrl, segCfg, ct, payload);
        return;
      }

      if (rest === 'expected.json') {
        const sha256 = computeHlsExpectedSha256(variant, baseCfg);
        const totalBytes = (variant === 'fmp4' ? 4096 : 0) + segCount * segPackets * 188;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, variant, segCount, totalBytes, sha256 }));
        return;
      }
    }

    // ----- DASH Manifests & Segments: /dash/<variant>/... -----
    // Variants: baseurl | template
    const dashMatch = /^\/dash\/(baseurl|template)\/(.+)$/.exec(pathname);
    if (dashMatch) {
      const variant = /** @type {'baseurl' | 'template'} */ (dashMatch[1]);
      const rest = dashMatch[2];
      const basePrefix = `/dash/${variant}`;
      const baseCfg = { ...(pathConfigs.get(basePrefix) || {}), ...(pathConfigs.get(pathname) || {}), ...parseQueryConfig(parsedUrl.searchParams) };
      const segCount = baseCfg.segmentCount || 10;
      const segBytes = (baseCfg.segmentPackets || 512) * 188;
      const baseSeed = baseCfg.seed || `dash-${variant}`;
      const qs = parsedUrl.search ? parsedUrl.search.replace(/&/g, '&amp;') : '';

      if (rest === 'manifest.mpd') {
        let xml;
        if (variant === 'baseurl') {
          xml = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT${segCount * 2}S">
  <Period id="1">
    <AdaptationSet mimeType="video/mp4" contentType="video" codecs="avc1.64001f">
      <Representation id="v720" bandwidth="2500000" width="1280" height="720">
        <BaseURL>video-720p.mp4${qs}</BaseURL>
      </Representation>
      <Representation id="v480" bandwidth="1000000" width="854" height="480">
        <BaseURL>video-480p.mp4${qs}</BaseURL>
      </Representation>
    </AdaptationSet>
    <AdaptationSet mimeType="audio/mp4" contentType="audio" codecs="mp4a.40.2">
      <Representation id="a128" bandwidth="128000">
        <BaseURL>audio-128k.m4a${qs}</BaseURL>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;
        } else {
          xml = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT${segCount * 2}S">
  <Period id="1">
    <AdaptationSet mimeType="video/mp4" contentType="video" codecs="avc1.64001f">
      <SegmentTemplate timescale="1000" duration="2000" startNumber="1" initialization="init-$RepresentationID$.mp4${qs}" media="seg-$RepresentationID$-$Number$.m4s${qs}" />
      <Representation id="v720" bandwidth="2500000" width="1280" height="720" />
    </AdaptationSet>
    <AdaptationSet mimeType="audio/mp4" contentType="audio" codecs="mp4a.40.2">
      <SegmentTemplate timescale="1000" duration="2000" startNumber="1" initialization="init-$RepresentationID$.mp4${qs}" media="seg-$RepresentationID$-$Number$.m4s${qs}" />
      <Representation id="a128" bandwidth="128000" />
    </AdaptationSet>
  </Period>
</MPD>`;
        }
        res.writeHead(200, { 'Content-Type': 'application/dash+xml', 'Access-Control-Allow-Origin': '*' });
        res.end(xml);
        recordRequest(req.method || 'GET', pathname, '', 200, Buffer.byteLength(xml), '');
        return;
      }

      if (variant === 'baseurl' && (rest === 'video-720p.mp4' || rest === 'video-480p.mp4' || rest === 'audio-128k.m4a')) {
        const size = rest.startsWith('audio') ? 1024 * 1024 : (baseCfg.size || 5 * 1024 * 1024);
        const ct = rest.endsWith('.m4a') ? 'audio/mp4' : 'video/mp4';
        serveMediaResource(req, res, parsedUrl, { ...baseCfg, size, seed: `${baseSeed}:${rest}` }, ct, null);
        return;
      }

      const initMatch = /^init-([a-z0-9]+)\.mp4$/i.exec(rest);
      if (initMatch) {
        const buf = generateFmp4Buffer(`${baseSeed}:init:${initMatch[1]}`, 4096, 'ftyp');
        serveMediaResource(req, res, parsedUrl, { ...baseCfg, mode: 'range' }, 'video/mp4', buf);
        return;
      }

      const tplSegMatch = /^seg-([a-z0-9]+)-(\d+)\.m4s$/i.exec(rest);
      if (tplSegMatch) {
        const repId = tplSegMatch[1];
        const segNum = Number.parseInt(tplSegMatch[2], 10);
        const applyFault = baseCfg.faultSegment == null || baseCfg.faultSegment === segNum - 1;
        const segCfg = applyFault ? baseCfg : { ...baseCfg, mode: 'range' };
        const buf = generateFmp4Buffer(`${baseSeed}:${repId}:seg:${segNum}`, segBytes, 'moof');
        serveMediaResource(req, res, parsedUrl, segCfg, 'video/iso.segment', buf);
        return;
      }

      if (rest === 'expected.json' && variant === 'template') {
        const hash = crypto.createHash('sha256');
        const repId = parsedUrl.searchParams.get('rep') || 'v720';
        hash.update(generateFmp4Buffer(`${baseSeed}:init:${repId}`, 4096, 'ftyp'));
        for (let i = 1; i <= segCount; i++) {
          hash.update(generateFmp4Buffer(`${baseSeed}:${repId}:seg:${i}`, segBytes, 'moof'));
        }
        const totalBytes = 4096 + segCount * segBytes;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, variant, repId, segCount, totalBytes, sha256: hash.digest('hex') }));
        return;
      }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  });

  server.on('connection', (sock) => {
    openSockets.add(sock);
    sock.on('close', () => openSockets.delete(sock));
  });

  return {
    server,
    setPathConfig,
    resetAll,
    resetStats,
    getStats: () => ({ ...stats, requests: [...stats.requests] }),
    signUrl(pathname, ttlMs = 5000) {
      const exp = Date.now() + ttlMs;
      const token = signToken(pathname, exp);
      return `${pathname}?token=${token}&exp=${exp}`;
    },
    mutatePath(pathname, seed) {
      const c1 = getCounter(`${pathname}:${seed || pathname}`);
      c1.version += 1;
      const c2 = getCounter(pathname);
      c2.version += 1;
      return c1.version;
    },
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(requestedPort, host, () => resolve(undefined));
      });
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : requestedPort;
      return { host, port, baseUrl: `http://${host}:${port}` };
    },
    async stop() {
      for (const sock of openSockets) sock.destroy();
      openSockets.clear();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    }
  };
}

// Standalone CLI execution: `node tools/testserver/index.mjs [--port 48900]`
const isDirectRun = process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url;
if (isDirectRun) {
  const portIdx = process.argv.indexOf('--port');
  const port = portIdx !== -1 ? Number(process.argv[portIdx + 1]) : 48900;
  const ts = createTestServer({ port });
  ts.start().then(({ baseUrl }) => {
    console.log(`Dloader testserver listening on ${baseUrl}`);
  });
}
