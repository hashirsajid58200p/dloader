// Lightweight HLS (.m3u8) & DASH (.mpd) manifest parsers (Service Worker compatible — zero DOMParser)

import { resolutionToLabel, qualityRank } from '../shared/schema.js';

export function resolveUrl(baseUrl, relative) {
  if (!relative) return '';
  try {
    return new URL(relative.trim(), baseUrl).toString();
  } catch {
    return relative.trim();
  }
}

function parseAttributes(attrString) {
  const attrs = {};
  const regex = /([A-Z0-9-]+)=("([^"]*)"|([^,]*))/gi;
  let match;
  while ((match = regex.exec(attrString)) !== null) {
    attrs[match[1].toUpperCase()] = match[3] !== undefined ? match[3] : match[4];
  }
  return attrs;
}

/**
 * Parse an HLS (.m3u8) playlist text (Master OR Media playlist).
 */
export function parseHlsManifest(text, baseUrl) {
  const lines = (text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'));

  if (isMaster) {
    const audioGroups = new Map(); // groupId -> [{ url, name, lang, isDefault }]
    const subtitles = [];
    const variants = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('#EXT-X-MEDIA:')) {
        const attrs = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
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
      } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
        const attrs = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
        // Find next non-comment URI line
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
          width = parseInt(parts[0], 10) || 0;
          height = parseInt(parts[1], 10) || 0;
        }
        const bandwidth = parseInt(attrs.BANDWIDTH || attrs['AVERAGE-BANDWIDTH'] || '0', 10) || 0;
        const codecs = attrs.CODECS || '';
        const audioGroupId = attrs.AUDIO || '';
        const groupAudios = audioGroups.get(audioGroupId) || [];
        const preferredAudio = groupAudios.find((a) => a.isDefault) || groupAudios[0] || null;

        variants.push({
          url: nextUri,
          audioUrl: preferredAudio ? preferredAudio.url : null,
          width,
          height,
          bandwidth,
          codecs,
          fps: parseFloat(attrs['FRAME-RATE'] || '0') || 0,
          label: resolutionToLabel(height, width),
          ext: 'mp4',
          protocol: 'hls',
          hasVideo: true,
          hasAudio: true
        });
      }
    }

    // Deduplicate variants by height + audioUrl, keeping highest bandwidth
    const dedup = new Map();
    for (const v of variants) {
      const key = v.height ? `${v.height}p` : `${v.bandwidth}`;
      const prev = dedup.get(key);
      if (!prev || v.bandwidth > prev.bandwidth) {
        dedup.set(key, v);
      }
    }

    const sorted = Array.from(dedup.values()).sort(
      (a, b) => qualityRank(b.height, b.bandwidth, true) - qualityRank(a.height, a.bandwidth, true)
    );

    // Expose standalone audio-only option if master has explicit audio tracks
    const audioTracks = [];
    for (const list of audioGroups.values()) {
      for (const a of list) {
        if (!audioTracks.some((x) => x.url === a.url)) {
          audioTracks.push({
            url: a.url,
            label: `Audio (${a.name})`,
            ext: 'm4a',
            protocol: 'hls',
            hasVideo: false,
            hasAudio: true,
            bandwidth: 128000
          });
        }
      }
    }

    return {
      isMaster: true,
      variants: sorted,
      audioTracks,
      subtitles
    };
  }

  // Media playlist (segments directly)
  let duration = 0;
  let mediaSequence = 0;
  let currentKey = null;
  let initMapUrl = null;
  let isLive = true;
  const segments = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSequence = parseInt(line.split(':')[1], 10) || 0;
    } else if (line.startsWith('#EXT-X-ENDLIST')) {
      isLive = false;
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MAP:'.length));
      if (attrs.URI) initMapUrl = resolveUrl(baseUrl, attrs.URI);
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-KEY:'.length));
      const method = (attrs.METHOD || 'NONE').toUpperCase();
      if (method === 'NONE') {
        currentKey = null;
      } else {
        currentKey = {
          method,
          uri: attrs.URI ? resolveUrl(baseUrl, attrs.URI) : '',
          iv: attrs.IV || null
        };
      }
    } else if (line.startsWith('#EXTINF:')) {
      const segDur = parseFloat(line.slice('#EXTINF:'.length).split(',')[0]) || 0;
      duration += segDur;
      for (let j = i + 1; j < lines.length; j++) {
        if (!lines[j].startsWith('#')) {
          segments.push({
            url: resolveUrl(baseUrl, lines[j]),
            duration: segDur,
            sequence: mediaSequence + segments.length,
            key: currentKey ? { ...currentKey } : null
          });
          i = j;
          break;
        }
      }
    }
  }

  return {
    isMaster: false,
    duration,
    isLive,
    initMapUrl,
    segments,
    encrypted: segments.some((s) => s.key && s.key.method !== 'NONE')
  };
}

function getXmlAttr(tag, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i');
  const m = re.exec(tag);
  return m ? m[1] : '';
}

function parseIsoDuration(iso) {
  if (!iso) return 0;
  const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?/i.exec(iso);
  if (!m) return 0;
  return (parseFloat(m[1] || '0') * 3600) + (parseFloat(m[2] || '0') * 60) + parseFloat(m[3] || '0');
}

/**
 * Lightweight DASH (.mpd) parser for Service Worker (handles BaseURL & SegmentTemplate patterns).
 */
export function parseDashManifest(xmlText, baseUrl) {
  const durationMatch = /mediaPresentationDuration\s*=\s*"([^"]+)"/i.exec(xmlText || '');
  const duration = durationMatch ? parseIsoDuration(durationMatch[1]) : 0;

  const videoReps = [];
  const audioReps = [];

  const adaptRegex = /<AdaptationSet([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
  let adaptMatch;
  while ((adaptMatch = adaptRegex.exec(xmlText || '')) !== null) {
    const adaptAttrs = adaptMatch[1];
    const adaptBody = adaptMatch[2];
    const adaptMime = getXmlAttr(adaptAttrs, 'mimeType').toLowerCase();
    const adaptContentType = getXmlAttr(adaptAttrs, 'contentType').toLowerCase();

    const repRegex = /<Representation([^>]*)>([\s\S]*?)<\/Representation>/gi;
    let repMatch;
    while ((repMatch = repRegex.exec(adaptBody)) !== null) {
      const repAttrs = repMatch[1];
      const repBody = repMatch[2];
      const mime = (getXmlAttr(repAttrs, 'mimeType') || adaptMime).toLowerCase();
      const id = getXmlAttr(repAttrs, 'id');
      const bandwidth = parseInt(getXmlAttr(repAttrs, 'bandwidth') || '0', 10) || 0;
      const width = parseInt(getXmlAttr(repAttrs, 'width') || '0', 10) || 0;
      const height = parseInt(getXmlAttr(repAttrs, 'height') || '0', 10) || 0;
      const codecs = getXmlAttr(repAttrs, 'codecs') || getXmlAttr(adaptAttrs, 'codecs');

      const baseUrlMatch = /<BaseURL[^>]*>([^<]+)<\/BaseURL>/i.exec(repBody);
      const repUrl = baseUrlMatch
        ? resolveUrl(baseUrl, baseUrlMatch[1].replace(/&amp;/g, '&'))
        : '';

      if (!repUrl) continue;

      const isAudio = mime.startsWith('audio/') || adaptContentType === 'audio';
      const isVideo = mime.startsWith('video/') || adaptContentType === 'video' || height > 0;

      if (isAudio) {
        audioReps.push({
          id,
          url: repUrl,
          bandwidth,
          codecs,
          mime,
          ext: mime.includes('webm') ? 'webm' : 'm4a'
        });
      } else if (isVideo) {
        videoReps.push({
          id,
          url: repUrl,
          width,
          height,
          bandwidth,
          codecs,
          mime,
          ext: mime.includes('webm') ? 'webm' : 'mp4'
        });
      }
    }
  }

  audioReps.sort((a, b) => b.bandwidth - a.bandwidth);
  const bestAudio = audioReps[0] || null;

  // Deduplicate video by height keeping highest bandwidth
  const byHeight = new Map();
  for (const v of videoReps) {
    const key = v.height ? `${v.height}p` : `${v.bandwidth}`;
    const prev = byHeight.get(key);
    if (!prev || v.bandwidth > prev.bandwidth) {
      byHeight.set(key, v);
    }
  }

  const formats = Array.from(byHeight.values())
    .sort((a, b) => qualityRank(b.height, b.bandwidth, true) - qualityRank(a.height, a.bandwidth, true))
    .map((v) => ({
      url: v.url,
      audioUrl: bestAudio ? bestAudio.url : null,
      width: v.width,
      height: v.height,
      bandwidth: v.bandwidth,
      codecs: v.codecs,
      label: resolutionToLabel(v.height, v.width),
      ext: 'mp4',
      protocol: bestAudio ? 'split' : 'direct',
      hasVideo: true,
      hasAudio: true,
      estimatedBytes: duration && v.bandwidth ? Math.round((duration * (v.bandwidth + (bestAudio?.bandwidth || 0))) / 8) : 0
    }));

  if (bestAudio) {
    formats.push({
      url: bestAudio.url,
      audioUrl: null,
      width: 0,
      height: 0,
      bandwidth: bestAudio.bandwidth,
      codecs: bestAudio.codecs,
      label: 'Audio',
      ext: bestAudio.ext,
      protocol: 'direct',
      hasVideo: false,
      hasAudio: true,
      estimatedBytes: duration && bestAudio.bandwidth ? Math.round((duration * bestAudio.bandwidth) / 8) : 0
    });
  }

  return { duration, formats };
}
