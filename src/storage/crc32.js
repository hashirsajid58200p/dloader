// @ts-check
// Fast IEEE 802.3 CRC32 (table-driven, supports both single-shot and streaming updates).

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * Create an incremental CRC32 calculator (constant O(1) memory for streaming verification).
 */
export function createCrc32() {
  let crc = 0xffffffff;
  return {
    /**
     * Feed a byte slice into the running CRC32.
     * @param {Uint8Array} bytes
     */
    update(bytes) {
      let c = crc;
      for (let i = 0; i < bytes.length; i++) {
        c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
      }
      crc = c;
    },
    /**
     * Finalize and return unsigned 32-bit CRC integer.
     * @returns {number}
     */
    digest() {
      return (crc ^ 0xffffffff) >>> 0;
    },
    /**
     * Finalize and return lowercase 8-char hex string.
     * @returns {string}
     */
    hex() {
      return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
    }
  };
}

/**
 * Compute unsigned 32-bit CRC32 of a Uint8Array or ArrayBuffer.
 * @param {Uint8Array | ArrayBuffer} data
 * @returns {number}
 */
export function crc32(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const h = createCrc32();
  h.update(bytes);
  return h.digest();
}

/**
 * Compute deterministic CRC32 over a UTF-8 string (used for journal record integrity checks).
 * @param {string} str
 * @returns {number}
 */
export function crc32String(str) {
  return crc32(new TextEncoder().encode(str));
}
