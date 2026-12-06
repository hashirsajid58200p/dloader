// Dloader Offscreen Document — Stall-Proof Parallel Segment Fetcher, 0x47 TS Stripper,
// AES-128 Web Crypto Decryptor, and Mediabunny Client-Side Muxer (TS->MP4 & Split Video+Audio)

import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  Mp4OutputFormat,
  Output,
  WebMOutputFormat
} from 'mediabunny';
import { parseHlsManifest } from '../background/parsers.js';

// Point Mediabunny to our bundled local worker for strict MV3 CSP compliance
globalThis[Symbol.for('mediabunny:workerUrl')] = chrome.runtime.getURL('mediabunny.worker.js');

const activeJobs = new Map(); // jobId -> { paused, canceled, controllers: Set, resumeResolvers: [] }
const blobUrls = new Map();   // jobId -> blobUrl

function reportProgress(jobId, data) {
  chrome.runtime.sendMessage({
    action: 'OFFSCREEN_PROGRESS',
    jobId,
    ...data
  }).catch(() => {});
}

async function waitIfPaused(state) {
  if (!state.paused || state.canceled) return;
  await new Promise((resolve) => {
    state.resumeResolvers.push(resolve);
  });
}

async function fetchWithRetry(url, state, { timeoutMs = 15000, maxRetries = 3, responseType = 'arraybuffer' } = {}) {
  let attempt = 0;
  let lastErr = null;

  while (attempt <= maxRetries) {
    if (state.canceled) throw new Error('Canceled');
    await waitIfPaused(state);
    if (state.canceled) throw new Error('Canceled');

    const controller = new AbortController();
    state.controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const resp = await fetch(url, {
        credentials: 'include',
        signal: controller.signal
      });
      clearTimeout(timer);
      state.controllers.delete(controller);

      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }

      if (responseType === 'text') return await resp.text();
      return await resp.arrayBuffer();
    } catch (err) {
      clearTimeout(timer);
      state.controllers.delete(controller);
      lastErr = err;
      if (state.canceled) throw new Error('Canceled');
      attempt++;
      if (attempt <= maxRetries) {
        await new Promise((r) => setTimeout(r, 600 * attempt));
      }
    }
  }

  throw lastErr || new Error('Segment fetch failed');
}

/**
 * Strip fake image/HTML headers prepended by anime/streaming CDNs to disguised MPEG-TS segments.
 * Verifies 0x47 sync byte across 3 consecutive 188-byte TS packets so we never false-match.
 */
function sanitizeTsSegment(buffer) {
  const bytes = new Uint8Array(buffer);
  const len = bytes.length;
  if (len < 188) return bytes;
  if (bytes[0] === 0x47 && (len < 376 || bytes[188] === 0x47)) {
    return bytes;
  }

  // fMP4 (ISOBMFF) segments start with ftyp / styp / moof / sidx — keep intact!
  if (len >= 8) {
    const tag = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (tag === 'ftyp' || tag === 'styp' || tag === 'moof' || tag === 'sidx' || tag === 'moov') {
      return bytes;
    }
  }

  // Scan first 4 KB for valid MPEG-TS 0x47 stride
  const scanLimit = Math.min(len - 376, 4096);
  for (let i = 0; i < scanLimit; i++) {
    if (bytes[i] === 0x47 && bytes[i + 188] === 0x47 && bytes[i + 376] === 0x47) {
      return bytes.subarray(i);
    }
  }
  return bytes;
}

function parseHexIv(hexStr, sequence) {
  const iv = new Uint8Array(16);
  if (hexStr) {
    const clean = hexStr.replace(/^0x/i, '').padStart(32, '0');
    for (let i = 0; i < 16; i++) {
      iv[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
    }
    return iv;
  }
  // Per HLS spec: when IV is omitted, use big-endian 128-bit media sequence number
  const view = new DataView(iv.buffer);
  view.setUint32(12, sequence >>> 0, false);
  return iv;
}

async function decryptAes128(dataBytes, keyCrypto, ivBytes) {
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-CBC', iv: ivBytes },
    keyCrypto,
    dataBytes
  );
  return new Uint8Array(decrypted);
}

/**
 * Download an HLS media playlist in parallel with pause/resume, retry, 0x47 strip, and AES-128.
 */
async function downloadHlsTrack(playlistUrl, state, threads, onProgress) {
  let manifestText = await fetchWithRetry(playlistUrl, state, { responseType: 'text' });
  let parsed = parseHlsManifest(manifestText, playlistUrl);

  // If a master playlist URL was passed directly, resolve its highest variant
  if (parsed.isMaster && parsed.variants.length > 0) {
    const best = parsed.variants[0];
    playlistUrl = best.url;
    manifestText = await fetchWithRetry(playlistUrl, state, { responseType: 'text' });
    parsed = parseHlsManifest(manifestText, playlistUrl);
  }

  if (!parsed.segments || parsed.segments.length === 0) {
    throw new Error('No playable segments found in HLS playlist');
  }

  // Optional fMP4 init segment (#EXT-X-MAP)
  let initChunk = null;
  if (parsed.initMapUrl) {
    const initBuf = await fetchWithRetry(parsed.initMapUrl, state);
    initChunk = new Uint8Array(initBuf);
  }

  const keyCache = new Map(); // uri -> CryptoKey
  const total = parsed.segments.length;
  const results = new Array(total);
  let nextIdx = 0;
  let completed = 0;
  let downloadedBytes = initChunk ? initChunk.byteLength : 0;
  let lastReportTs = Date.now();
  let lastReportBytes = 0;

  async function getCryptoKey(uri) {
    if (keyCache.has(uri)) return keyCache.get(uri);
    const keyBuf = await fetchWithRetry(uri, state);
    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      keyBuf,
      { name: 'AES-CBC' },
      false,
      ['decrypt']
    );
    keyCache.set(uri, cryptoKey);
    return cryptoKey;
  }

  async function worker() {
    while (true) {
      if (state.canceled) return;
      await waitIfPaused(state);
      if (state.canceled) return;

      const idx = nextIdx++;
      if (idx >= total) return;

      const seg = parsed.segments[idx];
      let rawBuf = await fetchWithRetry(seg.url, state);
      let chunk = new Uint8Array(rawBuf);

      if (seg.key && seg.key.method === 'AES-128' && seg.key.uri) {
        const keyCrypto = await getCryptoKey(seg.key.uri);
        const iv = parseHexIv(seg.key.iv, seg.sequence);
        chunk = await decryptAes128(chunk, keyCrypto, iv);
      }

      if (!initChunk) {
        chunk = sanitizeTsSegment(chunk);
      }

      results[idx] = chunk;
      completed++;
      downloadedBytes += chunk.byteLength;

      const now = Date.now();
      if (now - lastReportTs >= 350 || completed === total) {
        const dt = Math.max(0.1, (now - lastReportTs) / 1000);
        const speedBps = (downloadedBytes - lastReportBytes) / dt;
        lastReportTs = now;
        lastReportBytes = downloadedBytes;
        onProgress({
          completed,
          total,
          downloadedBytes,
          speedBps
        });
      }
    }
  }

  const workerCount = Math.max(1, Math.min(threads || 4, 8, total));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (state.canceled) throw new Error('Canceled');

  const parts = initChunk ? [initChunk, ...results] : results;
  const mime = initChunk ? 'video/mp4' : 'video/mp2t';
  return { blob: new Blob(parts, { type: mime }), isFmp4: Boolean(initChunk) };
}

/**
 * Download a single large stream (e.g. YouTube/IG/FB video or audio track) with live progress.
 */
async function downloadStreamToBlob(url, state, onProgress) {
  await waitIfPaused(state);
  if (state.canceled) throw new Error('Canceled');

  const controller = new AbortController();
  state.controllers.add(controller);

  try {
    const resp = await fetch(url, { credentials: 'include', signal: controller.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

    const totalBytes = parseInt(resp.headers.get('content-length') || '0', 10) || 0;
    const reader = resp.body?.getReader();
    if (!reader) {
      const buf = await resp.arrayBuffer();
      return new Blob([buf], { type: resp.headers.get('content-type') || 'video/mp4' });
    }

    const chunks = [];
    let received = 0;
    let lastTs = Date.now();
    let lastBytes = 0;

    while (true) {
      if (state.canceled) {
        await reader.cancel().catch(() => {});
        throw new Error('Canceled');
      }
      await waitIfPaused(state);

      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;

      const now = Date.now();
      if (now - lastTs >= 350) {
        const dt = Math.max(0.1, (now - lastTs) / 1000);
        const speedBps = (received - lastBytes) / dt;
        lastTs = now;
        lastBytes = received;
        onProgress({ received, totalBytes, speedBps });
      }
    }

    onProgress({ received, totalBytes: totalBytes || received, speedBps: 0 });
    return new Blob(chunks, { type: resp.headers.get('content-type') || 'video/mp4' });
  } finally {
    state.controllers.delete(controller);
  }
}

/**
 * Remux single media Blob (e.g. concatenated MPEG-TS) cleanly into MP4 using Mediabunny.
 */
async function remuxSingleToMp4(rawBlob) {
  const input = new Input({
    source: new BlobSource(rawBlob),
    formats: ALL_FORMATS
  });
  const target = new BufferTarget();
  const output = new Output({
    format: new Mp4OutputFormat(),
    target
  });
  const conversion = await Conversion.init({ input, output });
  if (!conversion.isValid) {
    throw new Error('Unsupported codec for MP4 remux');
  }
  await conversion.execute();
  return new Blob([target.buffer], { type: 'video/mp4' });
}

/**
 * Merge separate Video Blob + Audio Blob into a single playable MP4 (or WebM fallback) via Mediabunny.
 */
async function mergeVideoAndAudio(videoBlob, audioBlob, preferredExt = 'mp4') {
  const vInput = new Input({ source: new BlobSource(videoBlob), formats: ALL_FORMATS });
  const aInput = new Input({ source: new BlobSource(audioBlob), formats: ALL_FORMATS });

  const vTrack = await vInput.getPrimaryVideoTrack();
  const aTrack = await aInput.getPrimaryAudioTrack();
  if (!vTrack || !aTrack) {
    throw new Error('Could not locate primary video or audio track');
  }

  const useWebm = preferredExt === 'webm' || vTrack.codec === 'vp8' || vTrack.codec === 'vp9';
  const target = new BufferTarget();
  const output = new Output({
    format: useWebm ? new WebMOutputFormat() : new Mp4OutputFormat(),
    target
  });

  const vSource = new EncodedVideoPacketSource(vTrack.codec);
  const aSource = new EncodedAudioPacketSource(aTrack.codec);
  output.addVideoTrack(vSource);
  output.addAudioTrack(aSource);

  await output.start();

  const vConfig = await vTrack.getDecoderConfig();
  const aConfig = await aTrack.getDecoderConfig();

  async function pipeTrack(track, source, decoderConfig) {
    const sink = new EncodedPacketSink(track);
    let first = true;
    for await (const packet of sink.packets()) {
      if (first && decoderConfig) {
        await source.add(packet, { decoderConfig });
        first = false;
      } else {
        await source.add(packet);
      }
    }
  }

  await Promise.all([
    pipeTrack(vTrack, vSource, vConfig),
    pipeTrack(aTrack, aSource, aConfig)
  ]);

  await output.finalize();
  return {
    blob: new Blob([target.buffer], { type: useWebm ? 'video/webm' : 'video/mp4' }),
    ext: useWebm ? 'webm' : 'mp4'
  };
}

async function runJob({ jobId, filename, format, threads }) {
  const state = {
    paused: false,
    canceled: false,
    controllers: new Set(),
    resumeResolvers: []
  };
  activeJobs.set(jobId, state);

  try {
    let finalBlob = null;
    let finalFilename = filename;

    if (format.protocol === 'hls') {
      const videoTrack = await downloadHlsTrack(format.url, state, threads, ({ completed, total, downloadedBytes, speedBps }) => {
        const pct = Math.min(88, Math.round((completed / total) * (format.audioUrl ? 72 : 88)));
        reportProgress(jobId, {
          status: 'downloading',
          progress: pct,
          speedBps,
          downloadedBytes,
          segmentsDone: completed,
          segmentsTotal: total
        });
      });

      if (format.audioUrl) {
        const audioTrack = await downloadHlsTrack(format.audioUrl, state, threads, ({ completed, total, downloadedBytes, speedBps }) => {
          const pct = 72 + Math.min(18, Math.round((completed / total) * 18));
          reportProgress(jobId, {
            status: 'downloading',
            progress: pct,
            speedBps,
            downloadedBytes
          });
        });

        reportProgress(jobId, { status: 'muxing', progress: 92, speedBps: 0 });
        try {
          const merged = await mergeVideoAndAudio(videoTrack.blob, audioTrack.blob, 'mp4');
          finalBlob = merged.blob;
        } catch {
          // Fallback to video blob if audio mux fails
          finalBlob = videoTrack.blob;
        }
      } else {
        reportProgress(jobId, { status: 'muxing', progress: 92, speedBps: 0 });
        if (videoTrack.isFmp4) {
          finalBlob = videoTrack.blob;
        } else {
          try {
            finalBlob = await remuxSingleToMp4(videoTrack.blob);
          } catch {
            // Safe fallback so user still receives playable MPEG-TS file
            finalBlob = videoTrack.blob;
            finalFilename = filename.replace(/\.mp4$/i, '.ts');
          }
        }
      }
    } else if (format.protocol === 'split' && format.audioUrl) {
      let vReceived = 0;
      let vTotal = 0;
      let aReceived = 0;
      let aTotal = 0;

      const emitSplitProgress = (speedBps) => {
        const total = (vTotal + aTotal) || 1;
        const done = vReceived + aReceived;
        const pct = Math.min(90, Math.round((done / total) * 90));
        reportProgress(jobId, {
          status: 'downloading',
          progress: pct,
          speedBps,
          downloadedBytes: done,
          totalBytes: vTotal + aTotal
        });
      };

      const [videoBlob, audioBlob] = await Promise.all([
        downloadStreamToBlob(format.url, state, ({ received, totalBytes, speedBps }) => {
          vReceived = received;
          vTotal = totalBytes;
          emitSplitProgress(speedBps);
        }),
        downloadStreamToBlob(format.audioUrl, state, ({ received, totalBytes, speedBps }) => {
          aReceived = received;
          aTotal = totalBytes;
          emitSplitProgress(speedBps);
        })
      ]);

      reportProgress(jobId, { status: 'muxing', progress: 93, speedBps: 0 });
      try {
        const merged = await mergeVideoAndAudio(videoBlob, audioBlob, format.ext || 'mp4');
        finalBlob = merged.blob;
        if (merged.ext === 'webm' && finalFilename.endsWith('.mp4')) {
          finalFilename = finalFilename.replace(/\.mp4$/i, '.webm');
        }
      } catch {
        finalBlob = videoBlob;
      }
    } else {
      // Single direct fallback stream via offscreen
      finalBlob = await downloadStreamToBlob(format.url, state, ({ received, totalBytes, speedBps }) => {
        const pct = totalBytes > 0 ? Math.min(96, Math.round((received / totalBytes) * 96)) : 50;
        reportProgress(jobId, {
          status: 'downloading',
          progress: pct,
          speedBps,
          downloadedBytes: received,
          totalBytes
        });
      });
    }

    if (state.canceled) return;

    const blobUrl = URL.createObjectURL(finalBlob);
    blobUrls.set(jobId, blobUrl);

    await chrome.runtime.sendMessage({
      action: 'OFFSCREEN_READY_FOR_SAVE',
      jobId,
      blobUrl,
      filename: finalFilename,
      sizeBytes: finalBlob.size
    });
  } catch (err) {
    if (!state.canceled) {
      chrome.runtime.sendMessage({
        action: 'OFFSCREEN_ERROR',
        jobId,
        error: err?.message || 'Download failed'
      }).catch(() => {});
    }
  } finally {
    activeJobs.delete(jobId);
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return false;

  switch (msg.action) {
    case 'START_OFFSCREEN_DOWNLOAD':
      runJob(msg);
      sendResponse({ ok: true });
      return true;

    case 'PAUSE_OFFSCREEN_JOB': {
      const state = activeJobs.get(msg.jobId);
      if (state) state.paused = true;
      sendResponse({ ok: true });
      return true;
    }

    case 'RESUME_OFFSCREEN_JOB': {
      const state = activeJobs.get(msg.jobId);
      if (state) {
        state.paused = false;
        const resolvers = state.resumeResolvers.splice(0);
        resolvers.forEach((r) => r());
      }
      sendResponse({ ok: true });
      return true;
    }

    case 'CANCEL_OFFSCREEN_JOB': {
      const state = activeJobs.get(msg.jobId);
      if (state) {
        state.canceled = true;
        state.paused = false;
        state.resumeResolvers.splice(0).forEach((r) => r());
        state.controllers.forEach((c) => c.abort());
        state.controllers.clear();
        activeJobs.delete(msg.jobId);
      }
      const url = blobUrls.get(msg.jobId);
      if (url) {
        URL.revokeObjectURL(url);
        blobUrls.delete(msg.jobId);
      }
      sendResponse({ ok: true });
      return true;
    }

    case 'REVOKE_BLOB_URL': {
      const url = blobUrls.get(msg.jobId);
      if (url) {
        URL.revokeObjectURL(url);
        blobUrls.delete(msg.jobId);
      }
      sendResponse({ ok: true });
      return true;
    }

    default:
      return false;
  }
});
