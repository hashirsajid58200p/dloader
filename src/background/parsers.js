// Lightweight HLS (.m3u8) & DASH (.mpd) manifest parsers (Service Worker compatible — zero DOMParser)
// Re-exported from the single-source typed implementation in src/engine/manifests.js.

export {
  assertNotDrm,
  detectHlsDrm,
  expandDashTemplate,
  parseDashByteRange,
  parseDashManifest,
  parseHlsByteRange,
  parseHlsManifest,
  parseIsoDuration,
  resolveUrl
} from '../engine/manifests.js';
