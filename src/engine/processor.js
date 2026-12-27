// Shared Download & Mediabunny Muxer Engine
// Runs inside Offscreen Document on Chrome MV3, or directly inside Background Event Page on Firefox MV3.

import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  Mp3OutputFormat,
  Mp4OutputFormat,
  Output,
  WebMOutputFormat,
  canEncodeAudio
} from 'mediabunny';
import { registerMp3Encoder } from '@mediabunny/mp3-encoder';
import { parseHlsManifest } from '../background/parsers.js';

let mp3EncoderReady = false;
async function ensureMp3Encoder() {
  if (mp3EncoderReady) return;
  if (!(await canEncodeAudio('mp3'))) {
    registerMp3Encoder();
  }
  mp3EncoderReady = true;
}

async function transcodeToMp3(rawBlob, bitrate = 192000) {
  await ensureMp3Encoder();
  const input = new Input({ source: new BlobSource(rawBlob), formats: ALL_FORMATS });
  const target = new BufferTarget();
  const output = new Output({
    format: new Mp3OutputFormat({ xingHeader: true }),
    target
  });
  const conversion = await Conversion.init({
    input,
    output,
    video: { discard: true },
    audio: { codec: 'mp3', bitrate }
  });
  if (!conversion.isValid) throw new Error('Audio track cannot be converted to MP3');
  await conversion.execute();
  return new Blob([target.buffer], { type: 'audio/mpeg' });
}

let workerUrlConfigured = false;
function ensureWorkerUrl() {
  if (workerUrlConfigured) return;
  if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
    globalThis[Symbol.for('mediabunny:workerUrl')] = chrome.runtime.getURL('mediabunny.worker.js');
    workerUrlConfigured = true;
  }
}

const activeJobs = new Map(); // jobId -> { paused, canceled, controllers: Set, resumeResolvers: [] }
const blobUrls = new Map();   // jobId -> blobUrl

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

  // fMP4 (ISOBMFF) segments start with ftyp / styp / moof / sidx — keep intact
  if (len >= 8) {
    const tag = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (tag === 'ftyp' || tag === 'styp' || tag === 'moof' || tag === 'sidx' || tag === 'moov') {
      return bytes;
    }
  }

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

async function downloadHlsTrack(playlistUrl, state, threads, onProgress) {
  let manifestText = /** @type {string} */ (await fetchWithRetry(playlistUrl, state, { responseType: 'text' }));
  let parsed = parseHlsManifest(manifestText, playlistUrl);

  if (parsed.isMaster && parsed.variants.length > 0) {
    playlistUrl = parsed.variants[0].url;
    manifestText = /** @type {string} */ (await fetchWithRetry(playlistUrl, state, { responseType: 'text' }));
    parsed = parseHlsManifest(manifestText, playlistUrl);
  }

  if (!parsed.segments || parsed.segments.length === 0) {
    throw new Error('No playable segments found in HLS playlist');
  }

  let initChunk = null;
  if (parsed.initMapUrl) {
    const initBuf = /** @type {ArrayBuffer} */ (await fetchWithRetry(parsed.initMapUrl, state));
    initChunk = new Uint8Array(initBuf);
  }

  const keyCache = new Map();
  const total = parsed.segments.length;
  const results = new Array(total);
  let nextIdx = 0;
  let completed = 0;
  let downloadedBytes = initChunk ? initChunk.byteLength : 0;
  let lastReportTs = Date.now();
  let lastReportBytes = 0;

  async function getCryptoKey(uri) {
    if (keyCache.has(uri)) return keyCache.get(uri);
    const keyBuf = /** @type {ArrayBuffer} */ (await fetchWithRetry(uri, state));
    const cryptoKey = await crypto.subtle.importKey('raw', keyBuf, { name: 'AES-CBC' }, false, ['decrypt']);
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
      const rawBuf = /** @type {ArrayBuffer} */ (await fetchWithRetry(seg.url, state));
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
        onProgress({ completed, total, downloadedBytes, speedBps });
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

async function downloadStreamToBlob(url, state, onProgress) {
  await waitIfPaused(state);
  if (state.canceled) throw new Error('Canceled');

  const controller = new AbortController();
  state.controllers.add(controller);

  try {
    const resp = await fetch(url, {
      credentials: !(typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__) && String(url || '').includes('googlevideo.com') ? 'omit' : 'include',
      signal: controller.signal
    });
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

async function remuxSingleToMp4(rawBlob) {
  const input = new Input({ source: new BlobSource(rawBlob), formats: ALL_FORMATS });
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat(), target });
  const conversion = await Conversion.init({ input, output });
  if (!conversion.isValid) throw new Error('Unsupported codec for MP4 remux');
  await conversion.execute();
  return new Blob([target.buffer], { type: 'video/mp4' });
}

async function mergeVideoAndAudio(videoBlob, audioBlob, preferredExt = 'mp4') {
  const vInput = new Input({ source: new BlobSource(videoBlob), formats: ALL_FORMATS });
  const aInput = new Input({ source: new BlobSource(audioBlob), formats: ALL_FORMATS });

  const vTrack = await vInput.getPrimaryVideoTrack();
  const aTrack = await aInput.getPrimaryAudioTrack();
  if (!vTrack || !aTrack) throw new Error('Could not locate primary video or audio track');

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

export async function runProcessorJob({ jobId, filename, format, threads, skipObjectUrl = false, workerUrl = '' }, callbacks) {
  if (workerUrl) {
    globalThis[Symbol.for('mediabunny:workerUrl')] = workerUrl;
    workerUrlConfigured = true;
  } else {
    ensureWorkerUrl();
  }
  const { onProgress, onReadyForSave, onError } = callbacks;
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
        onProgress(jobId, {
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
          onProgress(jobId, { status: 'downloading', progress: pct, speedBps, downloadedBytes });
        });

        onProgress(jobId, { status: 'muxing', progress: 92, speedBps: 0 });
        try {
          const merged = await mergeVideoAndAudio(videoTrack.blob, audioTrack.blob, 'mp4');
          finalBlob = merged.blob;
        } catch {
          finalBlob = videoTrack.blob;
        }
      } else {
        onProgress(jobId, { status: 'muxing', progress: 92, speedBps: 0 });
        if (videoTrack.isFmp4) {
          finalBlob = videoTrack.blob;
        } else {
          try {
            finalBlob = await remuxSingleToMp4(videoTrack.blob);
          } catch {
            finalBlob = videoTrack.blob;
            finalFilename = filename.replace(/\.mp4$/i, '.ts');
          }
        }
      }
    } else if (format.protocol === 'split' && format.audioUrl) {
      let vReceived = 0, vTotal = 0, aReceived = 0, aTotal = 0;

      const emitSplit = (speedBps) => {
        const total = (vTotal + aTotal) || 1;
        const done = vReceived + aReceived;
        onProgress(jobId, {
          status: 'downloading',
          progress: Math.min(90, Math.round((done / total) * 90)),
          speedBps,
          downloadedBytes: done,
          totalBytes: vTotal + aTotal
        });
      };

      const [videoBlob, audioBlob] = await Promise.all([
        downloadStreamToBlob(format.url, state, ({ received, totalBytes, speedBps }) => {
          vReceived = received; vTotal = totalBytes; emitSplit(speedBps);
        }),
        downloadStreamToBlob(format.audioUrl, state, ({ received, totalBytes, speedBps }) => {
          aReceived = received; aTotal = totalBytes; emitSplit(speedBps);
        })
      ]);

      onProgress(jobId, { status: 'muxing', progress: 93, speedBps: 0 });
      try {
        const merged = await mergeVideoAndAudio(videoBlob, audioBlob, format.ext || 'mp4');
        finalBlob = merged.blob;
        if (merged.ext === 'webm' && finalFilename.endsWith('.mp4')) {
          finalFilename = finalFilename.replace(/\.mp4$/i, '.webm');
        }
      } catch {
        finalBlob = videoBlob;
      }
    } else if (format.protocol === 'mp3') {
      const sourceBlob = await downloadStreamToBlob(format.url, state, ({ received, totalBytes, speedBps }) => {
        onProgress(jobId, {
          status: 'downloading',
          progress: totalBytes > 0 ? Math.min(70, Math.round((received / totalBytes) * 70)) : 35,
          speedBps,
          downloadedBytes: received,
          totalBytes
        });
      });

      onProgress(jobId, { status: 'muxing', progress: 82, speedBps: 0 });
      try {
        finalBlob = await transcodeToMp3(sourceBlob, format.mp3Bitrate || 192000);
        if (!finalFilename.toLowerCase().endsWith('.mp3')) {
          finalFilename = finalFilename.replace(/\.[^.]+$/, '.mp3');
        }
      } catch {
        // Fallback to original audio container if codec cannot be decoded
        finalBlob = sourceBlob;
        finalFilename = finalFilename.replace(/\.mp3$/i, '.m4a');
      }
    } else {
      finalBlob = await downloadStreamToBlob(format.url, state, ({ received, totalBytes, speedBps }) => {
        onProgress(jobId, {
          status: 'downloading',
          progress: totalBytes > 0 ? Math.min(96, Math.round((received / totalBytes) * 96)) : 50,
          speedBps,
          downloadedBytes: received,
          totalBytes
        });
      });
    }

    if (state.canceled) return;

    if (skipObjectUrl) {
      await onReadyForSave(jobId, { blob: finalBlob, filename: finalFilename, sizeBytes: finalBlob.size });
    } else {
      const blobUrl = URL.createObjectURL(finalBlob);
      blobUrls.set(jobId, blobUrl);
      await onReadyForSave(jobId, { blobUrl, filename: finalFilename, sizeBytes: finalBlob.size });
    }
  } catch (err) {
    if (!state.canceled) {
      await onError(jobId, err?.message || 'Download failed');
    }
  } finally {
    activeJobs.delete(jobId);
  }
}

export function pauseProcessorJob(jobId) {
  const state = activeJobs.get(jobId);
  if (state) state.paused = true;
}

export function resumeProcessorJob(jobId) {
  const state = activeJobs.get(jobId);
  if (state) {
    state.paused = false;
    state.resumeResolvers.splice(0).forEach((r) => r());
  }
}

export function cancelProcessorJob(jobId) {
  const state = activeJobs.get(jobId);
  if (state) {
    state.canceled = true;
    state.paused = false;
    state.resumeResolvers.splice(0).forEach((r) => r());
    state.controllers.forEach((c) => c.abort());
    state.controllers.clear();
    activeJobs.delete(jobId);
  }
  revokeProcessorBlob(jobId);
}

export function revokeProcessorBlob(jobId) {
  const url = blobUrls.get(jobId);
  if (url) {
    URL.revokeObjectURL(url);
    blobUrls.delete(jobId);
  }
}
