// @ts-check
// Media payload & HTTP response integrity guards.
// Ensures HTML error pages, short/empty responses, and mismatched Content-Range headers
// are treated strictly as errors and NEVER saved as media.

import { DloaderError, ERROR_CODES } from '../shared/errors.js';

const NON_MEDIA_CONTENT_TYPES = [
  'text/html',
  'application/xhtml+xml',
  'text/plain',
  'application/json',
  'application/problem+json',
  'text/xml',
  'application/xml'
];

const MEDIA_EXTENSIONS = new Set([
  'mp4',
  'm4v',
  'm4a',
  'webm',
  'mkv',
  'mov',
  'ts',
  'm2ts',
  'mp3',
  'ogg',
  'ogv',
  'oga',
  'opus',
  'wav',
  'flac'
]);

/**
 * Check whether a filename has a recognized audio/video media extension.
 * @param {string} filename
 * @returns {boolean}
 */
export function isMediaFilename(filename) {
  const m = /\.([a-z0-9]{2,5})$/i.exec(String(filename || '').trim());
  if (!m) return false;
  return MEDIA_EXTENSIONS.has(m[1].toLowerCase());
}

/**
 * Reject HTTP responses whose Content-Type clearly indicates an HTML/text/JSON error page
 * instead of binary media.
 * @param {string | null | undefined} contentType
 * @param {string} [context]
 */
export function assertMediaContentType(contentType, context = 'Media response') {
  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (!ct) return;
  for (const bad of NON_MEDIA_CONTENT_TYPES) {
    if (ct === bad || ct.endsWith('+json') || ct.endsWith('+xml')) {
      // Allow DASH/HLS XML/M3U8 only when caller does not invoke assertMediaContentType on manifests
      if (ct === 'application/dash+xml' || ct.includes('mpegurl')) return;
      throw new DloaderError(
        ERROR_CODES.HTTP_ERROR,
        `${context}: server returned non-media Content-Type "${ct}" (likely HTML/error page)`
      );
    }
  }
}

/**
 * Inspect leading bytes of a binary payload and reject HTML, XML, or JSON error documents
 * even when served with a generic Content-Type such as `application/octet-stream`.
 * @param {Uint8Array} bytes
 * @param {string} [context]
 */
export function assertNotErrorPayloadBytes(bytes, context = 'Media payload') {
  if (!bytes || bytes.byteLength === 0) {
    throw new DloaderError(ERROR_CODES.HTTP_ERROR, `${context}: server returned empty 0-byte response`);
  }

  // Skip optional UTF-8 BOM and ASCII whitespace
  let start = 0;
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    start = 3;
  }
  while (start < bytes.byteLength && start < 64) {
    const b = bytes[start];
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
      start++;
    } else {
      break;
    }
  }
  if (start >= bytes.byteLength) return;

  const first = bytes[start];
  // Quick binary bypass: HTML/XML start with '<' (0x3c); JSON starts with '{' (0x7b)
  if (first !== 0x3c && first !== 0x7b) return;

  const sampleLen = Math.min(bytes.byteLength - start, 384);
  let head = '';
  for (let i = 0; i < sampleLen; i++) {
    const ch = bytes[start + i];
    if (ch === 0) return; // binary NUL bytes -> not an HTML/JSON text document
    head += String.fromCharCode(ch);
  }
  const low = head.toLowerCase();

  if (
    low.startsWith('<!doctype html') ||
    low.startsWith('<html') ||
    low.startsWith('<head') ||
    low.startsWith('<body') ||
    low.startsWith('<title') ||
    low.startsWith('<error') ||
    low.startsWith('<?xml')
  ) {
    throw new DloaderError(
      ERROR_CODES.HTTP_ERROR,
      `${context}: received HTML/XML error page instead of media`
    );
  }

  if (
    first === 0x7b &&
    (low.includes('"error"') || low.includes('"message"') || low.includes('"status"')) &&
    /^[\x20-\x7e\r\n\t]+$/.test(head)
  ) {
    throw new DloaderError(
      ERROR_CODES.HTTP_ERROR,
      `${context}: received JSON error payload instead of media`
    );
  }
}

/**
 * Parse `Content-Range: bytes start-end/total` (or `bytes *\/total`).
 * @param {string | null | undefined} header
 * @returns {{ start: number | null, end: number | null, total: number | null } | null}
 */
export function parseContentRangeStrict(header) {
  if (!header) return null;
  const m = /^bytes\s+(?:(\d+)-(\d+)|\*)\/(\d+|\*)$/i.exec(header.trim());
  if (!m) return null;
  return {
    start: m[1] !== undefined ? Number(m[1]) : null,
    end: m[2] !== undefined ? Number(m[2]) : null,
    total: m[3] !== '*' ? Number(m[3]) : null
  };
}
