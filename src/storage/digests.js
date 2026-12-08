// @ts-check
// Constant-RAM streaming SHA-256 and MD5 hashers + HTTP server digest header parser
// (supports `Digest`, `Repr-Digest`, `x-goog-hash`, and plain 32-hex S3-style `ETag` MD5).

/**
 * @typedef {{ algorithm: 'sha-256' | 'md5', expectedHex: string, source: string }} ServerDigestExpectation
 */

// ----- Streaming SHA-256 (FIPS 180-4, constant O(1) memory) -----

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

export function createSha256() {
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ]);
  const w = new Uint32Array(64);
  const block = new Uint8Array(64);
  let blockLen = 0;
  let totalBytes = 0;

  function compress(buf, offset) {
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      w[i] = ((buf[j] << 24) | (buf[j + 1] << 16) | (buf[j + 2] << 8) | buf[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }

  return {
    /** @param {Uint8Array} bytes */
    update(bytes) {
      let pos = 0;
      totalBytes += bytes.length;
      if (blockLen > 0) {
        const take = Math.min(64 - blockLen, bytes.length);
        block.set(bytes.subarray(0, take), blockLen);
        blockLen += take;
        pos += take;
        if (blockLen === 64) {
          compress(block, 0);
          blockLen = 0;
        }
      }
      while (pos + 64 <= bytes.length) {
        compress(bytes, pos);
        pos += 64;
      }
      if (pos < bytes.length) {
        block.set(bytes.subarray(pos), 0);
        blockLen = bytes.length - pos;
      }
    },
    /** @returns {string} lowercase 64-char hex */
    hex() {
      const bitHi = Math.floor((totalBytes * 8) / 0x100000000) >>> 0;
      const bitLo = ((totalBytes * 8) >>> 0);
      block[blockLen++] = 0x80;
      if (blockLen > 56) {
        block.fill(0, blockLen, 64);
        compress(block, 0);
        blockLen = 0;
      }
      block.fill(0, blockLen, 56);
      const dv = new DataView(block.buffer);
      dv.setUint32(56, bitHi, false);
      dv.setUint32(60, bitLo, false);
      compress(block, 0);
      let out = '';
      for (let i = 0; i < 8; i++) out += h[i].toString(16).padStart(8, '0');
      return out;
    }
  };
}

// ----- Streaming MD5 (RFC 1321, constant O(1) memory, for S3 ETag & x-goog-hash md5) -----

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
];
const MD5_K = new Uint32Array(64);
for (let i = 0; i < 64; i++) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
}

export function createMd5() {
  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const block = new Uint8Array(64);
  const m = new Uint32Array(16);
  let blockLen = 0;
  let totalBytes = 0;

  function compress(buf, offset) {
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      m[i] = (buf[j] | (buf[j + 1] << 8) | (buf[j + 2] << 16) | (buf[j + 3] << 24)) >>> 0;
    }
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      const tmp = D;
      D = C;
      C = B;
      const sum = (A + F + MD5_K[i] + m[g]) >>> 0;
      const rot = ((sum << MD5_S[i]) | (sum >>> (32 - MD5_S[i]))) >>> 0;
      B = (B + rot) >>> 0;
      A = tmp;
    }
    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  return {
    /** @param {Uint8Array} bytes */
    update(bytes) {
      let pos = 0;
      totalBytes += bytes.length;
      if (blockLen > 0) {
        const take = Math.min(64 - blockLen, bytes.length);
        block.set(bytes.subarray(0, take), blockLen);
        blockLen += take;
        pos += take;
        if (blockLen === 64) {
          compress(block, 0);
          blockLen = 0;
        }
      }
      while (pos + 64 <= bytes.length) {
        compress(bytes, pos);
        pos += 64;
      }
      if (pos < bytes.length) {
        block.set(bytes.subarray(pos), 0);
        blockLen = bytes.length - pos;
      }
    },
    /** @returns {string} lowercase 32-char hex */
    hex() {
      const bitHi = Math.floor((totalBytes * 8) / 0x100000000) >>> 0;
      const bitLo = ((totalBytes * 8) >>> 0);
      block[blockLen++] = 0x80;
      if (blockLen > 56) {
        block.fill(0, blockLen, 64);
        compress(block, 0);
        blockLen = 0;
      }
      block.fill(0, blockLen, 56);
      const dv = new DataView(block.buffer);
      dv.setUint32(56, bitLo, true);
      dv.setUint32(60, bitHi, true);
      compress(block, 0);
      const out = new Uint8Array(16);
      const odv = new DataView(out.buffer);
      odv.setUint32(0, a0, true);
      odv.setUint32(4, b0, true);
      odv.setUint32(8, c0, true);
      odv.setUint32(12, d0, true);
      return Array.from(out, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  };
}

/**
 * Decode a base64 string to lowercase hex.
 * @param {string} b64
 * @returns {string | null}
 */
function base64ToHex(b64) {
  try {
    const clean = b64.trim().replace(/^:|:$/g, '');
    const bin = atob(clean);
    let hex = '';
    for (let i = 0; i < bin.length; i++) {
      hex += bin.charCodeAt(i).toString(16).padStart(2, '0');
    }
    return hex;
  } catch {
    return null;
  }
}

/**
 * Parse server-provided digest expectations from HTTP response headers:
 * - `Digest: sha-256=<b64>` or `Repr-Digest: sha-256=:<b64>:`
 * - `x-goog-hash: md5=<b64>`
 * - `ETag: "<32-hex-chars>"` (plain S3-style single-part MD5; skips weak `W/` and multipart `-N` tags)
 *
 * @param {{ get(name: string): string | null } | Record<string, string>} headers
 * @returns {ServerDigestExpectation | null}
 */
export function parseServerDigestHeader(headers) {
  /** @param {string} k */
  const get = (k) => {
    if (typeof headers?.get === 'function') return headers.get(k);
    const rec = /** @type {Record<string, string>} */ (headers || {});
    return rec[k] || rec[k.toLowerCase()] || null;
  };

  // 1. Digest / Repr-Digest (SHA-256)
  const digestRaw = get('repr-digest') || get('digest') || '';
  const shaMatch = /sha-?256\s*=\s*:?([A-Za-z0-9+/=]+):?/i.exec(digestRaw);
  if (shaMatch) {
    const hex = base64ToHex(shaMatch[1]);
    if (hex && hex.length === 64) {
      return { algorithm: 'sha-256', expectedHex: hex, source: 'digest' };
    }
  }

  // 2. x-goog-hash (md5=<b64>)
  const googHash = get('x-goog-hash') || '';
  const googMd5 = /md5=([A-Za-z0-9+/=]+)/i.exec(googHash);
  if (googMd5) {
    const hex = base64ToHex(googMd5[1]);
    if (hex && hex.length === 32) {
      return { algorithm: 'md5', expectedHex: hex, source: 'x-goog-hash' };
    }
  }

  // 3. Plain 32-hex ETag (S3-style MD5, never weak W/ or multipart "-N")
  const etag = (get('etag') || '').trim();
  if (etag && !etag.startsWith('W/') && !etag.includes('-')) {
    const unquoted = etag.replace(/^"|"$/g, '').trim();
    if (/^[a-f0-9]{32}$/i.test(unquoted)) {
      return { algorithm: 'md5', expectedHex: unquoted.toLowerCase(), source: 'etag' };
    }
  }

  return null;
}
