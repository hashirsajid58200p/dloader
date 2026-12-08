// @ts-check
import crypto from 'node:crypto';
import { Readable } from 'node:stream';

const CHUNK_SIZE = 64 * 1024;
const ZERO_CHUNK = Buffer.alloc(CHUNK_SIZE);

/**
 * Derive a 32-byte AES-256 key from a string seed.
 * @param {string} seed
 * @returns {Buffer}
 */
export function keyFromSeed(seed) {
  return crypto.createHash('sha256').update(String(seed)).digest();
}

/**
 * Build a 16-byte big-endian AES-CTR IV for a given 16-byte block index.
 * @param {bigint} blockIndex
 * @returns {Buffer}
 */
function ivForBlock(blockIndex) {
  const iv = Buffer.alloc(16);
  const hi = blockIndex >> 64n;
  const lo = blockIndex & ((1n << 64n) - 1n);
  iv.writeBigUInt64BE(hi, 0);
  iv.writeBigUInt64BE(lo, 8);
  return iv;
}

/**
 * Generate an exact deterministic Buffer for [start, end] inclusive.
 * O(1) seek using AES-256-CTR.
 * @param {string} seed
 * @param {number} start
 * @param {number} end
 * @returns {Buffer}
 */
export function generateRangeBuffer(seed, start, end) {
  if (end < start) return Buffer.alloc(0);
  const length = end - start + 1;
  const key = keyFromSeed(seed);
  const blockIndex = BigInt(Math.floor(start / 16));
  const skip = start % 16;
  const cipher = crypto.createCipheriv('aes-256-ctr', key, ivForBlock(blockIndex));

  const out = Buffer.allocUnsafe(length);
  let remaining = length + skip;
  let written = 0;
  let pendingSkip = skip;

  while (remaining > 0) {
    const step = Math.min(CHUNK_SIZE, remaining);
    const enc = cipher.update(step === CHUNK_SIZE ? ZERO_CHUNK : ZERO_CHUNK.subarray(0, step));
    const slice = pendingSkip > 0 ? enc.subarray(pendingSkip) : enc;
    pendingSkip = 0;
    slice.copy(out, written);
    written += slice.length;
    remaining -= step;
  }
  cipher.final();
  return out;
}

/**
 * Create a streaming Readable that emits deterministic bytes for [start, end] inclusive.
 * Uses constant memory even for 4 GB+ files.
 * @param {string} seed
 * @param {number} start
 * @param {number} end
 * @param {{ chunkSize?: number }} [opts]
 * @returns {Readable}
 */
export function createDeterministicStream(seed, start, end, opts = {}) {
  const stepSize = Math.max(1024, Math.min(opts.chunkSize || CHUNK_SIZE, CHUNK_SIZE));
  const key = keyFromSeed(seed);
  const blockIndex = BigInt(Math.floor(start / 16));
  let pendingSkip = start % 16;
  let remaining = end >= start ? (end - start + 1) + pendingSkip : 0;
  const cipher = crypto.createCipheriv('aes-256-ctr', key, ivForBlock(blockIndex));

  return new Readable({
    read() {
      if (remaining <= 0) {
        cipher.final();
        this.push(null);
        return;
      }
      const step = Math.min(stepSize, remaining);
      const enc = cipher.update(step === CHUNK_SIZE ? ZERO_CHUNK : ZERO_CHUNK.subarray(0, step));
      remaining -= step;
      if (pendingSkip > 0) {
        const sliced = enc.subarray(pendingSkip);
        pendingSkip = 0;
        this.push(sliced);
      } else {
        this.push(enc);
      }
    }
  });
}

/** @type {Map<string, string>} */
const shaCache = new Map();

/**
 * Compute deterministic SHA-256 hex digest of a virtual file [0, size-1].
 * Streams in 64 KB chunks so memory stays constant even for multi-GB files.
 * @param {string} seed
 * @param {number} size
 * @returns {Promise<string>}
 */
export async function computeDeterministicSha256(seed, size) {
  const cacheKey = `${seed}:${size}`;
  const cached = shaCache.get(cacheKey);
  if (cached) return cached;

  const hash = crypto.createHash('sha256');
  if (size > 0) {
    const stream = createDeterministicStream(seed, 0, size - 1);
    for await (const chunk of stream) {
      hash.update(chunk);
    }
  }
  const digest = hash.digest('hex');
  if (shaCache.size > 64) {
    const first = shaCache.keys().next().value;
    if (first !== undefined) shaCache.delete(first);
  }
  shaCache.set(cacheKey, digest);
  return digest;
}

/**
 * Generate deterministic 188-byte MPEG-TS aligned segment bytes (starts with 0x47 every 188 bytes)
 * so HLS parsers & TS sanitizers treat them as authentic TS packets.
 * @param {string} seed
 * @param {number} packetCount
 * @returns {Buffer}
 */
export function generateTsSegment(seed, packetCount) {
  const totalBytes = packetCount * 188;
  const raw = generateRangeBuffer(seed, 0, totalBytes - 1);
  for (let offset = 0; offset < totalBytes; offset += 188) {
    raw[offset] = 0x47;
  }
  return raw;
}

/**
 * Generate a deterministic fMP4-like buffer starting with an ISOBMFF `ftyp` or `moof` header box
 * so `sanitizeTsSegment` preserves it intact.
 * @param {string} seed
 * @param {number} size
 * @param {'ftyp' | 'moof'} [boxType]
 * @returns {Buffer}
 */
export function generateFmp4Buffer(seed, size, boxType = 'moof') {
  const safeSize = Math.max(16, size);
  const buf = generateRangeBuffer(seed, 0, safeSize - 1);
  buf.writeUInt32BE(safeSize, 0);
  buf.write(boxType, 4, 4, 'ascii');
  return buf;
}

/**
 * Encrypt a buffer with AES-128-CBC (PKCS#7 padding) matching HLS METHOD=AES-128.
 * @param {Buffer} plain
 * @param {Buffer} key16
 * @param {number} sequence
 * @returns {Buffer}
 */
export function encryptHlsAes128(plain, key16, sequence) {
  const iv = Buffer.alloc(16);
  iv.writeUInt32BE(sequence >>> 0, 12);
  const cipher = crypto.createCipheriv('aes-128-cbc', key16, iv);
  return Buffer.concat([cipher.update(plain), cipher.final()]);
}
