// @ts-check
// Comprehensive Service-Worker & Worker-compatible HLS (.m3u8) and DASH (.mpd) manifest parsers
// with strict DRM detection (Widevine, PlayReady, FairPlay, SAMPLE-AES, CENC/EME).
// Zero DOMParser dependency so it runs identically in Service Workers, Dedicated Workers, and Node.js.

import { DloaderError, ERROR_CODES } from '../shared/errors.js';
import { formatCodecLabel, parseFrameRate, qualityRank, resolutionToLabel } from '../shared/schema.js';

/**
 * @typedef {{ start: number, end: number }} ByteRangeSpec
 */

/**
 * @typedef {{
 *   method: string,
 *   uri: string,
 *   iv: string | null,
 *   keyformat?: string
 * }} HlsKeySpec
 */

/**
 * @typedef {{
 *   url: string,
 *   byteRange: ByteRangeSpec | null
 * }} InitMapSpec
 */

/**
 * @typedef {{
 *   url: string,
 *   duration: number,
 *   sequence: number,
 *   discontinuitySeq: number,
 *   byteRange: ByteRangeSpec | null,
 *   key: HlsKeySpec | null,
 *   initMap: InitMapSpec | null
 * }} HlsSegmentSpec
 */

/**
 * @typedef {{
 *   url: string,
 *   audioUrl: string | null,
 *   width: number,
 *   height: number,
 *   bandwidth: number,
 *   codecs: string,
 *   codec: string,
 *   fps: number,
 *   label: string,
 *   ext: string,
 *   protocol: string,
 *   hasVideo: boolean,
 *   hasAudio: boolean
 * }} HlsVariantSpec
 */

/**
 * @typedef {{
 *   url: string,
 *   byteRange: ByteRangeSpec | null,
 *   duration: number,
 *   sequence: number,
 *   periodId: string,
 *   isInit: boolean
 * }} DashSegmentSpec
 */

/**
 * @typedef {{
 *   id: string,
 *   contentType: 'video' | 'audio',
 *   mime: string,
 *   codecs: string,
 *   width: number,
 *   height: number,
 *   fps: number,
 *   bandwidth: number,
 *   ext: string,
 *   addressing: 'template' | 'list' | 'base' | 'baseurl',
 *   baseUrl: string,
 *   initSegment: DashSegmentSpec | null,
 *   segments: DashSegmentSpec[],
 *   duration: number
 * }} DashTrackSpec
 */

const WIDEVINE_UUID = 'edef8ba9-79d6-4ace-a3c8-27dcd51d21ed';
const PLAYREADY_UUID = '9a04f079-9840-4286-ab92-e65be0885f95';
const FAIRPLAY_UUID = '94ce86fb-07ff-4f43-adb8-93d2fa968ca2';
const MARLIN_UUID = '5e629af5-38da-4063-8977-97ffbd9902d4';
const CLEARKEY_UUID = 'e2719d58-a985-b3c9-781a-b030af78d30e';

/**
 * Resolve a relative URI against a base URL.
 * @param {string} baseUrl
 * @param {string} relative
 * @returns {string}
 */
export function resolveUrl(baseUrl, relative) {
  if (!relative) return '';
  const trimmed = relative.trim();
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return trimmed;
  }
}

/**
 * Unescape common XML entities.
 * @param {string} s
 * @returns {string}
 */
function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/**
 * Parse HLS attribute list `KEY=VALUE,KEY2="VALUE2"`.
 * @param {string} attrString
 * @returns {Record<string, string>}
 */
function parseHlsAttributes(attrString) {
  /** @type {Record<string, string>} */
  const attrs = {};
  const regex = /([A-Z0-9-]+)=("([^"]*)"|([^,]*))/gi;
  let match;
  while ((match = regex.exec(attrString)) !== null) {
    attrs[match[1].toUpperCase()] = match[3] !== undefined ? match[3] : match[4];
  }
  return attrs;
}

/**
 * Parse an HLS BYTERANGE value `"length[@offset]"` into `{ start, end }` inclusive.
 * If `@offset` is omitted, uses `prevEndExclusive`.
 * @param {string} raw
 * @param {number} prevEndExclusive
 * @returns {ByteRangeSpec | null}
 */
export function parseHlsByteRange(raw, prevEndExclusive = 0) {
  if (!raw) return null;
  const clean = raw.replace(/^"|"$/g, '').trim();
  const m = /^(\d+)(?:@(\d+))?$/.exec(clean);
  if (!m) return null;
  const length = Number.parseInt(m[1], 10);
  const start = m[2] !== undefined ? Number.parseInt(m[2], 10) : prevEndExclusive;
  if (!Number.isFinite(length) || length <= 0 || !Number.isFinite(start) || start < 0) return null;
  return { start, end: start + length - 1 };
}

/**
 * Parse a DASH byte-range attribute `"start-end"` into `{ start, end }` inclusive.
 * @param {string} raw
 * @returns {ByteRangeSpec | null}
 */
export function parseDashByteRange(raw) {
  if (!raw) return null;
  const m = /^(\d+)-(\d+)$/.exec(raw.trim());
  if (!m) return null;
  const start = Number.parseInt(m[1], 10);
  const end = Number.parseInt(m[2], 10);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return { start, end };
}

/**
 * Classify whether an HLS `#EXT-X-KEY` / `#EXT-X-SESSION-KEY` attribute set indicates DRM.
 * Standard `AES-128` with identity keyformat is allowed; `SAMPLE-AES*` or DRM keyformats are refused.
 * @param {Record<string, string>} attrs
 * @returns {string | null} DRM system description if protected, else null
 */
export function detectHlsDrm(attrs) {
  const method = (attrs.METHOD || 'NONE').toUpperCase();
  const keyformat = (attrs.KEYFORMAT || '').toLowerCase();
  const uri = (attrs.URI || '').toLowerCase();

  if (keyformat.includes('com.apple.streamingkeydelivery') || uri.startsWith('skd://')) {
    return 'FairPlay (HLS)';
  }
  if (keyformat.includes(WIDEVINE_UUID) || keyformat.includes('widevine')) {
    return 'Widevine (HLS)';
  }
  if (keyformat.includes(PLAYREADY_UUID) || keyformat.includes('playready') || keyformat.includes('microsoft.com/drm')) {
    return 'PlayReady (HLS)';
  }
  if (keyformat.includes(MARLIN_UUID) || keyformat.includes('marlin')) {
    return 'Marlin DRM (HLS)';
  }
  if (method === 'SAMPLE-AES' || method === 'SAMPLE-AES-CTR' || method === 'SAMPLE-AES-CENC') {
    return `DRM (${method})`;
  }
  if (keyformat && keyformat !== 'identity') {
    return `DRM key server (${attrs.KEYFORMAT})`;
  }
  return null;
}

/**
 * Assert that a parsed manifest is not DRM-protected; throw typed `drm_protected` if it is.
 * @param {{ drmProtected?: boolean, drmSystems?: string[] }} parsed
 */
export function assertNotDrm(parsed) {
  if (parsed?.drmProtected) {
    const systems = parsed.drmSystems?.length ? parsed.drmSystems.join(', ') : 'Encrypted EME/DRM';
    throw new DloaderError(
      ERROR_CODES.DRM_PROTECTED,
      `DRM-protected stream detected (${systems}) — Dloader does not circumvent DRM.`
    );
  }
}

/**
 * Parse an HLS (.m3u8) playlist text (Master OR Media playlist).
 * Supports:
 *  - Master playlists with `#EXT-X-STREAM-INF`, `#EXT-X-MEDIA` (audio + subtitles), `#EXT-X-SESSION-KEY`
 *  - Media playlists with `AES-128` (including key rotation & IVs), `#EXT-X-MAP` (with optional BYTERANGE),
 *    `#EXT-X-BYTERANGE` (explicit & continuation offsets), `#EXT-X-DISCONTINUITY`, and live stream detection
 *  - DRM detection (`SAMPLE-AES`, FairPlay, Widevine, PlayReady, non-identity `KEYFORMAT`)
 *
 * @param {string} text
 * @param {string} baseUrl
 */
export function parseHlsManifest(text, baseUrl) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'));
  /** @type {Set<string>} */
  const drmSystems = new Set();

  // Check session-level DRM tags on both master and media playlists
  for (const line of lines) {
    if (line.startsWith('#EXT-X-SESSION-KEY:')) {
      const attrs = parseHlsAttributes(line.slice('#EXT-X-SESSION-KEY:'.length));
      const drm = detectHlsDrm(attrs);
      if (drm) drmSystems.add(drm);
    }
  }

  if (isMaster) {
    /** @type {Map<string, Array<{ url: string, name: string, lang: string, isDefault: boolean }>>} */
    const audioGroups = new Map();
    /** @type {Array<{ url: string, label: string, lang: string }>} */
    const subtitles = [];
    /** @type {HlsVariantSpec[]} */
    const variants = [];
    /** @type {Array<{ url: string, label: string, ext: string, protocol: string, hasVideo: boolean, hasAudio: boolean, bandwidth: number, codecs: string, codec: string, isOriginal: boolean, isConverted: boolean }>} */
    const streamAudioVariants = [];

    // Pass 1: collect all #EXT-X-MEDIA audio/subtitle groups first so #EXT-X-STREAM-INF
    // lines that appear earlier in the manifest (valid RFC 8216, e.g. Apple fMP4) still resolve audio.
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('#EXT-X-MEDIA:')) {
        const attrs = parseHlsAttributes(line.slice('#EXT-X-MEDIA:'.length));
        const type = (attrs.TYPE || '').toUpperCase();
        const uri = attrs.URI ? resolveUrl(baseUrl, attrs.URI) : '';
        if (type === 'AUDIO' && uri) {
          const groupId = attrs['GROUP-ID'] || 'default';
          const list = audioGroups.get(groupId) || [];
          list.push({
            url: uri,
            name: attrs.NAME || attrs.LANGUAGE || 'Audio',
            lang: attrs.LANGUAGE || '',
            isDefault: attrs.DEFAULT === 'YES'
          });
          audioGroups.set(groupId, list);
        } else if (type === 'SUBTITLES' && uri) {
          subtitles.push({
            url: uri,
            label: attrs.NAME || attrs.LANGUAGE || 'Subtitles',
            lang: attrs.LANGUAGE || ''
          });
        }
      }
    }

    // Pass 2: parse all #EXT-X-STREAM-INF variants against the complete audioGroups map
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        const attrs = parseHlsAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
        let nextUri = '';
        for (let j = i + 1; j < lines.length; j++) {
          if (!lines[j].startsWith('#')) {
            nextUri = resolveUrl(baseUrl, lines[j]);
            i = j;
            break;
          }
        }
        if (!nextUri) continue;

        let width = 0;
        let height = 0;
        if (attrs.RESOLUTION) {
          const parts = attrs.RESOLUTION.split('x');
          width = Number.parseInt(parts[0], 10) || 0;
          height = Number.parseInt(parts[1], 10) || 0;
        }
        const bandwidth = Number.parseInt(attrs.BANDWIDTH || attrs['AVERAGE-BANDWIDTH'] || '0', 10) || 0;
        const codecs = attrs.CODECS || '';
        const videoCodec = formatCodecLabel(codecs, '', 'video');
        const audioCodec = formatCodecLabel(codecs, '', 'audio');
        const isAudioOnlyStreamInf = height === 0 && width === 0 && !videoCodec && Boolean(audioCodec);
        if (isAudioOnlyStreamInf) {
          streamAudioVariants.push({
            url: nextUri,
            label: `Original Audio (${Math.round(bandwidth / 1000) || 128}k)`,
            ext: audioCodec === 'Opus' ? 'webm' : 'm4a',
            protocol: 'hls',
            hasVideo: false,
            hasAudio: true,
            bandwidth,
            codecs,
            codec: audioCodec || 'AAC',
            isOriginal: true,
            isConverted: false
          });
          continue;
        }
        const audioGroupId = attrs.AUDIO || '';
        const groupAudios = audioGroups.get(audioGroupId) || [];
        const preferredAudio = groupAudios.find((a) => a.isDefault) || groupAudios[0] || null;
        const fps = parseFrameRate(attrs['FRAME-RATE'] || '');

        variants.push({
          url: nextUri,
          audioUrl: preferredAudio ? preferredAudio.url : null,
          width,
          height,
          bandwidth,
          codecs,
          codec: videoCodec || formatCodecLabel(codecs, '', 'auto'),
          fps,
          label: resolutionToLabel(height, width),
          ext: 'mp4',
          protocol: 'hls',
          hasVideo: true,
          hasAudio: true
        });
      }
    }

    /**
     * Prefer browser/MP4-friendly audio codecs (AAC/Opus) over Dolby (AC-3/EC-3/AC-4) when
     * multiple variants exist at the same height (e.g. Apple BipBop aud1/aud2/aud3).
     * @param {string} codecs
     */
    const audioCodecScore = (codecs) => {
      const low = String(codecs || '').toLowerCase();
      if (low.includes('mp4a') || low.includes('opus')) return 2;
      if (low.includes('ac-3') || low.includes('ec-3') || low.includes('ac-4') || low.includes('dtsc')) return 0;
      return 1;
    };

    /** @type {Map<string, HlsVariantSpec>} */
    const dedup = new Map();
    for (const v of variants) {
      const fpsBucket = v.fps >= 50 ? '60' : (v.fps > 0 ? String(Math.round(v.fps)) : '0');
      const key = v.height ? `${v.height}p_${fpsBucket}` : `${v.bandwidth}`;
      const prev = dedup.get(key);
      if (!prev) {
        dedup.set(key, v);
      } else {
        const curScore = audioCodecScore(v.codecs);
        const prevScore = audioCodecScore(prev.codecs);
        if (curScore > prevScore || (curScore === prevScore && v.bandwidth > prev.bandwidth)) {
          dedup.set(key, v);
        }
      }
    }

    const drmProtected = drmSystems.size > 0;
    const sorted = drmProtected
      ? []
      : Array.from(dedup.values()).sort(
          (a, b) => qualityRank(b.height, b.bandwidth, true, b.fps) - qualityRank(a.height, a.bandwidth, true, a.fps)
        );

    /** @type {Array<{ url: string, label: string, ext: string, protocol: string, hasVideo: boolean, hasAudio: boolean, bandwidth: number, codecs?: string, codec: string, isOriginal: boolean, isConverted: boolean }>} */
    const audioTracks = [];
    if (!drmProtected) {
      for (const list of audioGroups.values()) {
        for (const a of list) {
          if (!audioTracks.some((x) => x.url === a.url)) {
            audioTracks.push({
              url: a.url,
              label: `Original Audio (${a.name})`,
              ext: 'm4a',
              protocol: 'hls',
              hasVideo: false,
              hasAudio: true,
              bandwidth: 128000,
              codec: 'AAC',
              isOriginal: true,
              isConverted: false
            });
          }
        }
      }
      if (streamAudioVariants.length > 0) {
        streamAudioVariants.sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));
        const bestAudioStream = streamAudioVariants[0];
        if (!audioTracks.some((x) => x.url === bestAudioStream.url)) {
          audioTracks.push(bestAudioStream);
        }
      }
    }

    return {
      isMaster: true,
      variants: sorted,
      audioTracks,
      subtitles,
      drmProtected,
      drmSystems: Array.from(drmSystems),
      // Keep media fields present with safe defaults for uniform typing
      duration: 0,
      targetDuration: 4,
      mediaSequence: 0,
      isLive: false,
      initMapUrl: /** @type {string | null} */ (null),
      initMap: /** @type {InitMapSpec | null} */ (null),
      segments: /** @type {HlsSegmentSpec[]} */ ([]),
      encrypted: false
    };
  }

  // Media playlist
  let duration = 0;
  let targetDuration = 4;
  let mediaSequence = 0;
  let discontinuitySeq = 0;
  /** @type {HlsKeySpec | null} */
  let currentKey = null;
  /** @type {InitMapSpec | null} */
  let currentInitMap = null;
  /** @type {InitMapSpec | null} */
  let firstInitMap = null;
  let isLive = true;
  let playlistType = '';
  /** @type {ByteRangeSpec | null} */
  let pendingByteRange = null;
  /** @type {Map<string, number>} */
  const lastByteRangeEndByUri = new Map();
  let lastByteRangeEnd = 0;
  let pendingDuration = 0;
  let hasPendingInf = false;
  /** @type {HlsSegmentSpec[]} */
  const segments = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSequence = Number.parseInt(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length), 10) || 0;
    } else if (line.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) {
      discontinuitySeq = Number.parseInt(line.slice('#EXT-X-DISCONTINUITY-SEQUENCE:'.length), 10) || 0;
    } else if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      targetDuration = Math.max(1, Number.parseFloat(line.slice('#EXT-X-TARGETDURATION:'.length)) || 4);
    } else if (line.startsWith('#EXT-X-PLAYLIST-TYPE:')) {
      playlistType = line.slice('#EXT-X-PLAYLIST-TYPE:'.length).trim().toUpperCase();
      if (playlistType === 'VOD') isLive = false;
    } else if (line.startsWith('#EXT-X-ENDLIST')) {
      isLive = false;
    } else if (line.startsWith('#EXT-X-DISCONTINUITY')) {
      discontinuitySeq++;
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseHlsAttributes(line.slice('#EXT-X-MAP:'.length));
      if (attrs.URI) {
        const mapUrl = resolveUrl(baseUrl, attrs.URI);
        const mapRange = attrs.BYTERANGE ? parseHlsByteRange(attrs.BYTERANGE, 0) : null;
        currentInitMap = { url: mapUrl, byteRange: mapRange };
        if (!firstInitMap) firstInitMap = currentInitMap;
      }
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseHlsAttributes(line.slice('#EXT-X-KEY:'.length));
      const drm = detectHlsDrm(attrs);
      if (drm) drmSystems.add(drm);
      const method = (attrs.METHOD || 'NONE').toUpperCase();
      if (method === 'NONE') {
        currentKey = null;
      } else {
        currentKey = {
          method,
          uri: attrs.URI ? resolveUrl(baseUrl, attrs.URI) : '',
          iv: attrs.IV || null,
          keyformat: attrs.KEYFORMAT || ''
        };
      }
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const raw = line.slice('#EXT-X-BYTERANGE:'.length).trim();
      pendingByteRange = parseHlsByteRange(raw, lastByteRangeEnd);
    } else if (line.startsWith('#EXTINF:')) {
      pendingDuration = Number.parseFloat(line.slice('#EXTINF:'.length).split(',')[0]) || 0;
      hasPendingInf = true;
    } else if (!line.startsWith('#') && hasPendingInf) {
      const segUrl = resolveUrl(baseUrl, line);
      let resolvedRange = pendingByteRange;
      if (resolvedRange) {
        // Track continuation offset per URI (RFC 8216 §4.3.2.2)
        lastByteRangeEnd = resolvedRange.end + 1;
        lastByteRangeEndByUri.set(segUrl, lastByteRangeEnd);
      } else if (lastByteRangeEndByUri.has(segUrl)) {
        lastByteRangeEnd = lastByteRangeEndByUri.get(segUrl) || 0;
      }

      duration += pendingDuration;
      segments.push({
        url: segUrl,
        duration: pendingDuration,
        sequence: mediaSequence + segments.length,
        discontinuitySeq,
        byteRange: resolvedRange,
        key: currentKey ? { ...currentKey } : null,
        initMap: currentInitMap ? { ...currentInitMap } : null
      });
      pendingByteRange = null;
      pendingDuration = 0;
      hasPendingInf = false;
    }
  }

  return {
    isMaster: false,
    variants: /** @type {HlsVariantSpec[]} */ ([]),
    audioTracks: /** @type {Array<{ url: string, label: string, ext: string, protocol: string, hasVideo: boolean, hasAudio: boolean, bandwidth: number }>} */ ([]),
    subtitles: /** @type {Array<{ url: string, label: string, lang: string }>} */ ([]),
    duration,
    targetDuration,
    mediaSequence,
    isLive,
    initMapUrl: firstInitMap ? firstInitMap.url : null,
    initMap: firstInitMap,
    segments,
    encrypted: segments.some((s) => Boolean(s.key && s.key.method !== 'NONE')),
    drmProtected: drmSystems.size > 0,
    drmSystems: Array.from(drmSystems)
  };
}

// ============================================================================
// DASH (.mpd) PARSER (Multi-Period, SegmentTemplate + SegmentTimeline,
// SegmentList, SegmentBase, BaseURL, and DRM Detection)
// ============================================================================

/**
 * Extract an XML attribute value from a tag's attribute substring.
 * @param {string} tag
 * @param {string} name
 * @returns {string}
 */
function getXmlAttr(tag, name) {
  const re = new RegExp(`(?:^|[\\s])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(tag);
  if (!m) return '';
  return decodeXmlEntities(m[1] !== undefined ? m[1] : m[2]);
}

/**
 * Parse ISO-8601 duration (e.g. `PT1H2M3.5S`, `PT20S`) into seconds.
 * @param {string} iso
 * @returns {number}
 */
export function parseIsoDuration(iso) {
  if (!iso) return 0;
  const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?/i.exec(iso.trim());
  if (!m) return 0;
  const days = Number.parseFloat(m[1] || '0') || 0;
  const hours = Number.parseFloat(m[2] || '0') || 0;
  const mins = Number.parseFloat(m[3] || '0') || 0;
  const secs = Number.parseFloat(m[4] || '0') || 0;
  return days * 86400 + hours * 3600 + mins * 60 + secs;
}

/**
 * Extract immediate child `<BaseURL>` text (without descending into nested Period/AdaptationSet/Representation tags).
 * @param {string} xmlBody
 * @returns {string}
 */
function extractDirectBaseUrl(xmlBody) {
  // Strip child containers so we only read the BaseURL belonging to this level
  const stripped = xmlBody
    .replace(/<Period\b[\s\S]*?<\/Period>/gi, '')
    .replace(/<AdaptationSet\b[\s\S]*?<\/AdaptationSet>/gi, '')
    .replace(/<Representation\b[\s\S]*?(?:\/>|<\/Representation>)/gi, '');
  const m = /<BaseURL[^>]*>([\s\S]*?)<\/BaseURL>/i.exec(stripped);
  return m ? decodeXmlEntities(m[1].trim()) : '';
}

/**
 * Scan XML fragment for DASH `<ContentProtection>` DRM elements.
 * @param {string} xmlFragment
 * @param {Set<string>} outSystems
 */
function collectDashDrmSystems(xmlFragment, outSystems) {
  const cpRegex = /<ContentProtection\b([^>]*?)(?:\/>|>([\s\S]*?)<\/ContentProtection>)/gi;
  let m;
  while ((m = cpRegex.exec(xmlFragment || '')) !== null) {
    const attrs = m[1] || '';
    const body = m[2] || '';
    const scheme = getXmlAttr(attrs, 'schemeIdUri').toLowerCase();
    const val = getXmlAttr(attrs, 'value').toLowerCase();
    const combined = `${scheme} ${val} ${attrs.toLowerCase()} ${body.toLowerCase()}`;

    if (combined.includes(WIDEVINE_UUID) || combined.includes('widevine')) {
      outSystems.add('Widevine (DASH)');
    } else if (combined.includes(PLAYREADY_UUID) || combined.includes('playready') || combined.includes('mspr:pro')) {
      outSystems.add('PlayReady (DASH)');
    } else if (combined.includes(FAIRPLAY_UUID) || combined.includes('fairplay')) {
      outSystems.add('FairPlay (DASH)');
    } else if (combined.includes(MARLIN_UUID) || combined.includes('marlin')) {
      outSystems.add('Marlin DRM (DASH)');
    } else if (combined.includes(CLEARKEY_UUID) || combined.includes('clearkey')) {
      outSystems.add('ClearKey EME (DASH)');
    } else if (
      scheme.includes('mp4protection') &&
      (val === 'cenc' || val === 'cbcs' || val === 'cbc1' || val === 'cens' || combined.includes('default_kid'))
    ) {
      outSystems.add(`CENC Encryption (${val || 'cenc'})`);
    } else if (combined.includes('default_kid') || combined.includes('cenc:pssh')) {
      outSystems.add('Encrypted CENC/EME (DASH)');
    }
  }
}

/**
 * Expand a DASH `SegmentTemplate` URL template with `$RepresentationID$`, `$Bandwidth$`,
 * `$Number$`, `$Number%0Nd$`, `$Time$`, `$Time%0Nd$`, and `$$`.
 * @param {string} template
 * @param {{ repId?: string, bandwidth?: number, number?: number, time?: number }} vars
 * @returns {string}
 */
export function expandDashTemplate(template, vars) {
  return String(template || '').replace(
    /\$\$|\$(RepresentationID|Bandwidth|Number|Time)(?:%0(\d+)d)?\$/g,
    (full, token, widthStr) => {
      if (full === '$$') return '$';
      if (token === 'RepresentationID') return String(vars.repId ?? '');
      const rawNum =
        token === 'Bandwidth'
          ? (vars.bandwidth ?? 0)
          : token === 'Number'
            ? (vars.number ?? 0)
            : (vars.time ?? 0);
      const str = String(Math.floor(Number(rawNum) || 0));
      if (widthStr) {
        const width = Number.parseInt(widthStr, 10) || 0;
        return str.padStart(width, '0');
      }
      return str;
    }
  );
}

/**
 * Extract the first `<SegmentTemplate ...>` (either self-closing or with `<SegmentTimeline>`) from an XML body,
 * ignoring child `<Representation>` blocks when `ignoreReps` is true.
 * @param {string} xmlBody
 * @param {boolean} [ignoreReps]
 * @returns {{ attrs: string, body: string } | null}
 */
function extractSegmentTemplate(xmlBody, ignoreReps = false) {
  const scope = ignoreReps
    ? xmlBody.replace(/<Representation\b[\s\S]*?(?:\/>|<\/Representation>)/gi, '')
    : xmlBody;
  const m = /<SegmentTemplate\b([^>]*?)(?:\/>|>([\s\S]*?)<\/SegmentTemplate>)/i.exec(scope);
  if (!m) return null;
  return { attrs: m[1] || '', body: m[2] || '' };
}

/**
 * Extract `<SegmentList>` from an XML body.
 * @param {string} xmlBody
 * @param {boolean} [ignoreReps]
 * @returns {{ attrs: string, body: string } | null}
 */
function extractSegmentList(xmlBody, ignoreReps = false) {
  const scope = ignoreReps
    ? xmlBody.replace(/<Representation\b[\s\S]*?(?:\/>|<\/Representation>)/gi, '')
    : xmlBody;
  const m = /<SegmentList\b([^>]*?)>([\s\S]*?)<\/SegmentList>/i.exec(scope);
  if (!m) return null;
  return { attrs: m[1] || '', body: m[2] || '' };
}

/**
 * Extract `<SegmentBase>` from an XML body.
 * @param {string} xmlBody
 * @param {boolean} [ignoreReps]
 * @returns {{ attrs: string, body: string } | null}
 */
function extractSegmentBase(xmlBody, ignoreReps = false) {
  const scope = ignoreReps
    ? xmlBody.replace(/<Representation\b[\s\S]*?(?:\/>|<\/Representation>)/gi, '')
    : xmlBody;
  const m = /<SegmentBase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/SegmentBase>)/i.exec(scope);
  if (!m) return null;
  return { attrs: m[1] || '', body: m[2] || '' };
}

/**
 * Parse `<SegmentTimeline>` `<S t="..." d="..." r="..."/>` entries into concrete `(time, duration)` items.
 * @param {string} tplBody
 * @param {number} timescale
 * @param {number} periodDurationSec
 * @returns {Array<{ t: number, d: number }>}
 */
function parseSegmentTimeline(tplBody, timescale, periodDurationSec) {
  const tlMatch = /<SegmentTimeline\b[^>]*>([\s\S]*?)<\/SegmentTimeline>/i.exec(tplBody || '');
  if (!tlMatch) return [];
  const entries = [];
  const sRegex = /<S\b([^>]*?)\/?>/gi;
  let m;
  let runningTime = 0;

  while ((m = sRegex.exec(tlMatch[1])) !== null) {
    const attrs = m[1] || '';
    const tAttr = getXmlAttr(attrs, 't');
    const dAttr = getXmlAttr(attrs, 'd');
    const rAttr = getXmlAttr(attrs, 'r');
    if (tAttr !== '') runningTime = Number.parseFloat(tAttr) || 0;
    const d = Number.parseFloat(dAttr) || 0;
    if (d <= 0) continue;

    let repeat = rAttr !== '' ? Number.parseInt(rAttr, 10) : 0;
    if (repeat < 0) {
      // r="-1" means repeat until end of period
      const periodTicks = periodDurationSec > 0 ? Math.round(periodDurationSec * timescale) : d;
      const remaining = Math.max(d, periodTicks - runningTime);
      repeat = Math.max(0, Math.ceil(remaining / d) - 1);
    }

    // Hard safety cap so malformed manifests cannot OOM
    const count = Math.min(repeat + 1, 50000);
    for (let k = 0; k < count; k++) {
      entries.push({ t: runningTime, d });
      runningTime += d;
    }
  }
  return entries;
}

/**
 * Parse `<Period>` blocks from an MPD, or treat the full MPD body as a single Period if none exist.
 * @param {string} xmlText
 * @param {number} mpdDuration
 * @returns {Array<{ id: string, duration: number, body: string }>}
 */
function extractDashPeriods(xmlText, mpdDuration) {
  const periods = [];
  const periodRegex = /<Period\b([^>]*)>([\s\S]*?)<\/Period>/gi;
  let m;
  let idx = 0;
  while ((m = periodRegex.exec(xmlText || '')) !== null) {
    idx++;
    const attrs = m[1] || '';
    const body = m[2] || '';
    const id = getXmlAttr(attrs, 'id') || String(idx);
    const startSec = parseIsoDuration(getXmlAttr(attrs, 'start'));
    const durSec = parseIsoDuration(getXmlAttr(attrs, 'duration'));
    periods.push({ id, startSec, duration: durSec, body });
  }
  if (periods.length === 0) {
    return [{ id: '1', duration: mpdDuration, body: xmlText || '' }];
  }
  // Fill missing per-period durations from next period's `start` or overall `mpdDuration`
  for (let i = 0; i < periods.length; i++) {
    if (periods[i].duration <= 0) {
      const nextStart = periods[i + 1]?.startSec;
      if (nextStart && nextStart > periods[i].startSec) {
        periods[i].duration = nextStart - periods[i].startSec;
      } else if (mpdDuration > 0) {
        periods[i].duration = Math.max(0, mpdDuration - periods[i].startSec) || mpdDuration / periods.length;
      }
    }
  }
  return periods.map(({ id, duration, body }) => ({ id, duration, body }));
}

/**
 * Parse a DASH (.mpd) XML manifest.
 * Supports:
 *  - Multi-Period and Multi-AdaptationSet manifests
 *  - `SegmentTemplate` (`$RepresentationID$`, `$Bandwidth$`, `$Number$`, `$Number%0Nd$`, `$Time$`, `$Time%0Nd$`, `<SegmentTimeline>` & fixed `duration`)
 *  - `SegmentList` (`<Initialization>`, `<SegmentURL media mediaRange>`)
 *  - `SegmentBase` (`<Initialization range>`, `indexRange`, `<BaseURL>`)
 *  - `BaseURL` single-file tracks (direct or split video+audio)
 *  - Strict `<ContentProtection>` DRM detection (Widevine, PlayReady, FairPlay, ClearKey, CENC)
 *
 * @param {string} xmlText
 * @param {string} baseUrl
 */
export function parseDashManifest(xmlText, baseUrl) {
  const xml = String(xmlText || '');
  const mpdOpen = /<MPD\b([^>]*)>/i.exec(xml);
  const mpdAttrs = mpdOpen ? mpdOpen[1] : '';
  const mpdDuration = parseIsoDuration(getXmlAttr(mpdAttrs, 'mediaPresentationDuration'));
  const mpdType = getXmlAttr(mpdAttrs, 'type').toLowerCase();
  const isLive = mpdType === 'dynamic';

  /** @type {Set<string>} */
  const drmSystems = new Set();
  collectDashDrmSystems(xml, drmSystems);

  const mpdBaseRel = extractDirectBaseUrl(xml);
  const mpdBase = mpdBaseRel ? resolveUrl(baseUrl, mpdBaseRel) : baseUrl;

  const periods = extractDashPeriods(xml, mpdDuration);

  /** @type {Map<string, DashTrackSpec>} */
  const videoTrackMap = new Map();
  /** @type {Map<string, DashTrackSpec>} */
  const audioTrackMap = new Map();

  for (const period of periods) {
    const periodBaseRel = extractDirectBaseUrl(period.body);
    const periodBase = periodBaseRel ? resolveUrl(mpdBase, periodBaseRel) : mpdBase;
    const periodDur = period.duration > 0 ? period.duration : mpdDuration;

    const adaptRegex = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
    let adaptMatch;
    let adaptIdx = 0;

    while ((adaptMatch = adaptRegex.exec(period.body)) !== null) {
      adaptIdx++;
      const adaptAttrs = adaptMatch[1] || '';
      const adaptBody = adaptMatch[2] || '';
      const adaptMime = getXmlAttr(adaptAttrs, 'mimeType').toLowerCase();
      const adaptContentType = getXmlAttr(adaptAttrs, 'contentType').toLowerCase();
      const adaptCodecs = getXmlAttr(adaptAttrs, 'codecs');
      const adaptFrameRate = parseFrameRate(getXmlAttr(adaptAttrs, 'frameRate') || getXmlAttr(adaptAttrs, 'maxFrameRate'));
      const adaptBaseRel = extractDirectBaseUrl(adaptBody);
      const adaptBase = adaptBaseRel ? resolveUrl(periodBase, adaptBaseRel) : periodBase;

      const adaptTpl = extractSegmentTemplate(adaptBody, true);
      const adaptList = extractSegmentList(adaptBody, true);
      const adaptSegBase = extractSegmentBase(adaptBody, true);

      // Match both `<Representation ...>...</Representation>` and self-closing `<Representation ... />`
      const repRegex = /<Representation\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Representation>)/gi;
      let repMatch;
      let repIdx = 0;

      while ((repMatch = repRegex.exec(adaptBody)) !== null) {
        repIdx++;
        const repAttrs = repMatch[1] || '';
        const repBody = repMatch[2] || '';
        const mime = (getXmlAttr(repAttrs, 'mimeType') || adaptMime).toLowerCase();
        const id = getXmlAttr(repAttrs, 'id') || `p${period.id}_a${adaptIdx}_r${repIdx}`;
        const bandwidth = Number.parseInt(getXmlAttr(repAttrs, 'bandwidth') || '0', 10) || 0;
        const width = Number.parseInt(getXmlAttr(repAttrs, 'width') || '0', 10) || 0;
        const height = Number.parseInt(getXmlAttr(repAttrs, 'height') || '0', 10) || 0;
        const codecs = getXmlAttr(repAttrs, 'codecs') || adaptCodecs;
        const fps = parseFrameRate(getXmlAttr(repAttrs, 'frameRate')) || adaptFrameRate;

        const isAudio = mime.startsWith('audio/') || adaptContentType === 'audio';
        const isVideo = !isAudio && (mime.startsWith('video/') || adaptContentType === 'video' || height > 0);
        if (!isAudio && !isVideo) continue;

        const repBaseRel = extractDirectBaseUrl(repBody);
        const repBase = repBaseRel ? resolveUrl(adaptBase, repBaseRel) : adaptBase;

        const repTpl = extractSegmentTemplate(repBody, false);
        const repList = extractSegmentList(repBody, false);
        const repSegBase = extractSegmentBase(repBody, false);

        /** @type {'template' | 'list' | 'base' | 'baseurl'} */
        let addressing = 'baseurl';
        /** @type {DashSegmentSpec | null} */
        let initSegment = null;
        /** @type {DashSegmentSpec[]} */
        const periodSegments = [];

        if (repTpl || adaptTpl) {
          addressing = 'template';
          // Merge Representation-level overrides on top of AdaptationSet-level template
          const mergedAttrs = `${adaptTpl?.attrs || ''} ${repTpl?.attrs || ''}`;
          const mergedBody = (repTpl?.body && /<SegmentTimeline/i.test(repTpl.body))
            ? repTpl.body
            : (adaptTpl?.body || repTpl?.body || '');

          const mediaTpl = getXmlAttr(repTpl?.attrs || '', 'media') || getXmlAttr(adaptTpl?.attrs || '', 'media');
          const initTpl = getXmlAttr(repTpl?.attrs || '', 'initialization') || getXmlAttr(adaptTpl?.attrs || '', 'initialization');
          const timescale = Number.parseInt(
            getXmlAttr(repTpl?.attrs || '', 'timescale') || getXmlAttr(adaptTpl?.attrs || '', 'timescale') || '1',
            10
          ) || 1;
          const segDurTicks = Number.parseInt(
            getXmlAttr(repTpl?.attrs || '', 'duration') || getXmlAttr(adaptTpl?.attrs || '', 'duration') || '0',
            10
          ) || 0;
          const startNumber = Number.parseInt(
            getXmlAttr(repTpl?.attrs || '', 'startNumber') || getXmlAttr(adaptTpl?.attrs || '', 'startNumber') || '1',
            10
          );
          const safeStartNum = Number.isFinite(startNumber) ? startNumber : 1;

          if (initTpl) {
            const initUrl = resolveUrl(repBase, expandDashTemplate(initTpl, { repId: id, bandwidth }));
            initSegment = {
              url: initUrl,
              byteRange: null,
              duration: 0,
              sequence: -1,
              periodId: period.id,
              isInit: true
            };
          }

          if (mediaTpl) {
            const timeline = parseSegmentTimeline(mergedBody, timescale, periodDur);
            if (timeline.length > 0) {
              for (let k = 0; k < timeline.length; k++) {
                const entry = timeline[k];
                const segNum = safeStartNum + k;
                const segUrl = resolveUrl(
                  repBase,
                  expandDashTemplate(mediaTpl, { repId: id, bandwidth, number: segNum, time: entry.t })
                );
                periodSegments.push({
                  url: segUrl,
                  byteRange: null,
                  duration: entry.d / timescale,
                  sequence: segNum,
                  periodId: period.id,
                  isInit: false
                });
              }
            } else if (segDurTicks > 0) {
              const segDurSec = segDurTicks / timescale;
              const effectiveDur = periodDur > 0 ? periodDur : segDurSec;
              const segCount = Math.max(1, Math.min(50000, Math.ceil(effectiveDur / segDurSec)));
              for (let k = 0; k < segCount; k++) {
                const segNum = safeStartNum + k;
                const timeTicks = k * segDurTicks;
                const segUrl = resolveUrl(
                  repBase,
                  expandDashTemplate(mediaTpl, { repId: id, bandwidth, number: segNum, time: timeTicks })
                );
                periodSegments.push({
                  url: segUrl,
                  byteRange: null,
                  duration: segDurSec,
                  sequence: segNum,
                  periodId: period.id,
                  isInit: false
                });
              }
            } else if (!mergedAttrs.includes('duration') && !mediaTpl.includes('$Number') && !mediaTpl.includes('$Time')) {
              // Single media template URL
              periodSegments.push({
                url: resolveUrl(repBase, expandDashTemplate(mediaTpl, { repId: id, bandwidth, number: safeStartNum, time: 0 })),
                byteRange: null,
                duration: periodDur,
                sequence: safeStartNum,
                periodId: period.id,
                isInit: false
              });
            }
          }
        } else if (repList || adaptList) {
          addressing = 'list';
          const listNode = repList || adaptList;
          const timescale = Number.parseInt(getXmlAttr(listNode?.attrs || '', 'timescale') || '1', 10) || 1;
          const durTicks = Number.parseInt(getXmlAttr(listNode?.attrs || '', 'duration') || '0', 10) || 0;
          const segDurSec = durTicks > 0 ? durTicks / timescale : 0;

          const initMatch =
            /<Initialization\b([^>]*?)\/?>/i.exec(listNode?.body || '') ||
            /<Initialization\b([^>]*?)\/?>/i.exec(adaptList?.body || '') ||
            /<Initialization\b([^>]*?)\/?>/i.exec(repSegBase?.body || '') ||
            /<Initialization\b([^>]*?)\/?>/i.exec(adaptSegBase?.body || '');
          if (initMatch) {
            const initSrc = getXmlAttr(initMatch[1], 'sourceURL');
            const initRange = parseDashByteRange(getXmlAttr(initMatch[1], 'range'));
            const initUrl = initSrc ? resolveUrl(repBase, initSrc) : repBase;
            if (initUrl) {
              initSegment = {
                url: initUrl,
                byteRange: initRange,
                duration: 0,
                sequence: -1,
                periodId: period.id,
                isInit: true
              };
            }
          }

          const segUrlRegex = /<SegmentURL\b([^>]*?)\/?>/gi;
          let sm;
          let idx = 0;
          while ((sm = segUrlRegex.exec(listNode?.body || '')) !== null) {
            const mediaAttr = getXmlAttr(sm[1], 'media');
            const rangeAttr = getXmlAttr(sm[1], 'mediaRange');
            const url = mediaAttr ? resolveUrl(repBase, mediaAttr) : repBase;
            if (!url) continue;
            periodSegments.push({
              url,
              byteRange: parseDashByteRange(rangeAttr),
              duration: segDurSec,
              sequence: idx++,
              periodId: period.id,
              isInit: false
            });
          }
        } else if (repSegBase || adaptSegBase) {
          addressing = 'base';
          if (repBase && repBase !== baseUrl) {
            periodSegments.push({
              url: repBase,
              byteRange: null,
              duration: periodDur,
              sequence: 0,
              periodId: period.id,
              isInit: false
            });
          }
        } else if (repBaseRel) {
          addressing = 'baseurl';
          periodSegments.push({
            url: repBase,
            byteRange: null,
            duration: periodDur,
            sequence: 0,
            periodId: period.id,
            isInit: false
          });
        }

        if (periodSegments.length === 0) continue;

        const targetMap = isAudio ? audioTrackMap : videoTrackMap;
        // Group multi-period continuations by track key (height+codecs or id)
        const trackKey = periods.length > 1
          ? (isAudio ? `audio:${bandwidth}` : `video:${height}p:${width}x${height}`)
          : `${id}:${bandwidth}:${height}`;

        const existing = targetMap.get(trackKey);
        if (existing) {
          // Append next period's init + segments in order
          if (initSegment && initSegment.url !== existing.initSegment?.url) {
            existing.segments.push(initSegment);
          }
          existing.segments.push(...periodSegments);
          existing.duration += periodDur;
        } else {
          targetMap.set(trackKey, {
            id,
            contentType: isAudio ? 'audio' : 'video',
            mime,
            codecs,
            width,
            height,
            fps,
            bandwidth,
            ext: mime.includes('webm') ? 'webm' : (isAudio ? 'm4a' : 'mp4'),
            addressing,
            baseUrl: repBase,
            initSegment,
            segments: periodSegments,
            duration: periodDur
          });
        }
      }
    }
  }

  const videoTracks = Array.from(videoTrackMap.values()).sort(
    (a, b) => qualityRank(b.height, b.bandwidth, true, b.fps) - qualityRank(a.height, a.bandwidth, true, a.fps)
  );
  const audioTracks = Array.from(audioTrackMap.values()).sort((a, b) => b.bandwidth - a.bandwidth);
  const bestAudio = audioTracks[0] || null;

  // Deduplicate formats by exact height + fps bucket keeping highest bandwidth
  /** @type {Map<string, DashTrackSpec>} */
  const byHeight = new Map();
  for (const v of videoTracks) {
    const fpsBucket = v.fps >= 50 ? '60' : (v.fps > 0 ? String(Math.round(v.fps)) : '0');
    const key = v.height ? `${v.height}p_${fpsBucket}` : `${v.bandwidth}`;
    const prev = byHeight.get(key);
    if (!prev || v.bandwidth > prev.bandwidth) byHeight.set(key, v);
  }

  const totalDuration = mpdDuration || Math.max(0, ...videoTracks.map((t) => t.duration));

  /** @type {Array<Record<string, any>>} */
  const formats = Array.from(byHeight.values())
    .sort((a, b) => qualityRank(b.height, b.bandwidth, true, b.fps) - qualityRank(a.height, a.bandwidth, true, a.fps))
    .map((v) => {
      const isSingleFile =
        (v.addressing === 'baseurl' || v.addressing === 'base') &&
        v.segments.length === 1 &&
        (!bestAudio || ((bestAudio.addressing === 'baseurl' || bestAudio.addressing === 'base') && bestAudio.segments.length === 1));
      const cleanCodec = formatCodecLabel(v.codecs, v.mime, 'video') || formatCodecLabel(v.codecs, v.mime, 'auto');

      if (isSingleFile) {
        return {
          url: v.segments[0].url,
          audioUrl: bestAudio ? bestAudio.segments[0].url : null,
          representationId: v.id,
          audioRepresentationId: bestAudio ? bestAudio.id : null,
          width: v.width,
          height: v.height,
          fps: v.fps || 0,
          bandwidth: v.bandwidth,
          codecs: v.codecs,
          codec: cleanCodec,
          label: resolutionToLabel(v.height, v.width),
          ext: v.ext === 'webm' ? 'webm' : 'mp4',
          protocol: bestAudio ? 'split' : 'direct',
          hasVideo: true,
          hasAudio: true,
          estimatedBytes: totalDuration && v.bandwidth
            ? Math.round((totalDuration * (v.bandwidth + (bestAudio?.bandwidth || 0))) / 8)
            : 0
        };
      }

      // Segmented DASH (SegmentTemplate / SegmentList / Multi-Period)
      return {
        url: baseUrl,
        audioUrl: null,
        representationId: v.id,
        audioRepresentationId: bestAudio ? bestAudio.id : null,
        width: v.width,
        height: v.height,
        fps: v.fps || 0,
        bandwidth: v.bandwidth,
        codecs: v.codecs,
        codec: cleanCodec,
        label: resolutionToLabel(v.height, v.width),
        ext: v.ext === 'webm' ? 'webm' : 'mp4',
        protocol: 'dash',
        hasVideo: true,
        hasAudio: Boolean(bestAudio),
        estimatedBytes: totalDuration && v.bandwidth
          ? Math.round((totalDuration * (v.bandwidth + (bestAudio?.bandwidth || 0))) / 8)
          : 0
      };
    });

  if (bestAudio) {
    const audioSingleFile = (bestAudio.addressing === 'baseurl' || bestAudio.addressing === 'base') && bestAudio.segments.length === 1;
    const audioCodec = formatCodecLabel(bestAudio.codecs, bestAudio.mime, 'audio') || 'AAC';
    formats.push({
      url: audioSingleFile ? bestAudio.segments[0].url : baseUrl,
      audioUrl: null,
      representationId: bestAudio.id,
      audioRepresentationId: null,
      width: 0,
      height: 0,
      fps: 0,
      bandwidth: bestAudio.bandwidth,
      codecs: bestAudio.codecs,
      codec: audioCodec,
      label: 'Original Audio',
      ext: bestAudio.ext,
      protocol: audioSingleFile ? 'direct' : 'dash',
      isOriginal: true,
      isConverted: false,
      hasVideo: false,
      hasAudio: true,
      estimatedBytes: totalDuration && bestAudio.bandwidth ? Math.round((totalDuration * bestAudio.bandwidth) / 8) : 0
    });
  }

  const drmProtected = drmSystems.size > 0;
  return {
    duration: totalDuration,
    isLive,
    drmProtected,
    drmSystems: Array.from(drmSystems),
    periodCount: periods.length,
    videoTracks,
    audioTracks,
    formats: drmProtected ? [] : formats
  };
}
