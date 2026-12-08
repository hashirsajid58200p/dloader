// @ts-check
// Constant-RAM OPFS Streaming Assembler & MediaBunny Muxer.
//
// Never constructs a full-file Blob in RAM:
// - Reads staged segment files on demand via MediaBunny `CustomSource` backed by OPFS `readSegmentSlice`.
// - Writes muxed MP4/WebM output directly to OPFS `assembled.out` via MediaBunny `StreamTarget`
//   backed by `FileSystemSyncAccessHandle`.
// - Concatenation (for fMP4 or raw `.ts` fallback) streams in bounded 256 KB slices straight to OPFS.

import {
  ALL_FORMATS,
  Conversion,
  CustomSource,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  WebMOutputFormat
} from 'mediabunny';
import { ASSEMBLED_OUTPUT_FILENAME } from '../storage/opfs.js';
import { DloaderError, ERROR_CODES } from '../shared/errors.js';

const CONCAT_SLICE_BYTES = 256 * 1024;

/**
 * @typedef {{ filename: string, length: number }} SegmentFileRef
 */

/**
 * Create a MediaBunny `CustomSource` that exposes an ordered list of OPFS segment files
 * as one seamless virtual byte stream in constant RAM (reads only requested slices off disk).
 * @param {import('../storage/opfs.js').OpfsStagingStore} opfs
 * @param {string} jobId
 * @param {SegmentFileRef[]} segments
 */
export function createOpfsTrackSource(opfs, jobId, segments) {
  /** @type {Array<{ filename: string, start: number, end: number, length: number }>} */
  const table = [];
  let cursor = 0;
  for (const seg of segments) {
    if (!seg || seg.length <= 0) continue;
    table.push({
      filename: seg.filename,
      start: cursor,
      end: cursor + seg.length,
      length: seg.length
    });
    cursor += seg.length;
  }
  const totalSize = cursor;

  /**
   * Binary-search the first segment containing byte offset `pos`.
   * @param {number} pos
   */
  function findSegmentIndex(pos) {
    let lo = 0;
    let hi = table.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const entry = table[mid];
      if (pos < entry.start) {
        hi = mid - 1;
      } else if (pos >= entry.end) {
        lo = mid + 1;
      } else {
        return mid;
      }
    }
    return -1;
  }

  return new CustomSource({
    maxCacheSize: 4 * 1024 * 1024, // bounded 4 MiB cache
    prefetchProfile: 'fileSystem',
    getSize: () => totalSize,
    async read(start, end) {
      const clampedStart = Math.max(0, start);
      const clampedEnd = Math.min(totalSize, end);
      const wanted = clampedEnd - clampedStart;
      if (wanted <= 0) return new Uint8Array(0);

      const out = new Uint8Array(wanted);
      let outPos = 0;
      let logicalPos = clampedStart;
      let idx = findSegmentIndex(logicalPos);

      while (outPos < wanted && idx >= 0 && idx < table.length) {
        const entry = table[idx];
        const segOffset = logicalPos - entry.start;
        const toRead = Math.min(wanted - outPos, entry.end - logicalPos);
        const slice = await opfs.readSegmentSlice(jobId, entry.filename, segOffset, toRead);
        out.set(slice, outPos);
        outPos += slice.byteLength;
        logicalPos += slice.byteLength;
        if (slice.byteLength < toRead) break;
        idx++;
      }

      return outPos === wanted ? out : out.subarray(0, outPos);
    }
  });
}

/**
 * Create a MediaBunny `StreamTarget` that writes directly to an OPFS `FileSystemSyncAccessHandle`
 * at exact positions with zero full-file RAM buffering.
 * @param {import('../storage/opfs.js').OpfsStagingStore} opfs
 * @param {string} jobId
 * @param {string} [outputFileName]
 */
export async function createOpfsStreamTarget(opfs, jobId, outputFileName = ASSEMBLED_OUTPUT_FILENAME) {
  const handle = await opfs.openNamedSyncHandle(jobId, outputFileName, { truncateZero: true });
  let closed = false;
  let maxEnd = 0;

  const closeHandle = (flush) => {
    if (closed) return;
    closed = true;
    if (flush) {
      try {
        handle.flush();
      } catch {
        // ignore
      }
    }
    try {
      handle.close();
    } catch {
      // ignore
    }
  };

  /** @type {WritableStream<import('mediabunny').StreamTargetChunk>} */
  const writable = new WritableStream({
    write(chunk) {
      if (closed) throw new Error('OPFS output handle already closed');
      const data = chunk.data;
      const pos = chunk.position;
      let written = 0;
      while (written < data.byteLength) {
        const view = written === 0 ? data : data.subarray(written);
        const n = handle.write(view, { at: pos + written });
        if (!Number.isFinite(n) || n <= 0) {
          throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, `Short OPFS mux write at ${pos + written}`);
        }
        written += n;
      }
      if (pos + written > maxEnd) maxEnd = pos + written;
    },
    close() {
      closeHandle(true);
    },
    abort() {
      closeHandle(false);
    }
  });

  const target = new StreamTarget(writable, { chunked: true, chunkSize: 1024 * 1024 });
  return {
    target,
    getBytesWritten: () => maxEnd,
    ensureClosed: () => closeHandle(true)
  };
}

/**
 * Streaming-concatenate an ordered list of OPFS segment files into `outputFileName` in bounded 256 KB slices.
 * Constant RAM regardless of file size.
 * @param {import('../storage/opfs.js').OpfsStagingStore} opfs
 * @param {string} jobId
 * @param {SegmentFileRef[]} segments
 * @param {string} [outputFileName]
 * @returns {Promise<number>} total bytes written
 */
export async function concatenateSegmentsToOpfs(
  opfs,
  jobId,
  segments,
  outputFileName = ASSEMBLED_OUTPUT_FILENAME
) {
  const handle = await opfs.openNamedSyncHandle(jobId, outputFileName, { truncateZero: true });
  let writePos = 0;

  try {
    for (const seg of segments) {
      if (!seg || seg.length <= 0) continue;
      await opfs.streamReadSegment(
        jobId,
        seg.filename,
        (slice) => {
          let offset = 0;
          while (offset < slice.byteLength) {
            const view = offset === 0 ? slice : slice.subarray(offset);
            const n = handle.write(view, { at: writePos + offset });
            if (!Number.isFinite(n) || n <= 0) {
              throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, `Short OPFS concat write at ${writePos}`);
            }
            offset += n;
          }
          writePos += slice.byteLength;
        },
        { sliceBytes: CONCAT_SLICE_BYTES }
      );
    }
    handle.flush();
    return writePos;
  } finally {
    try {
      handle.close();
    } catch {
      // ignore
    }
  }
}

/**
 * Remux a single-track OPFS stream (e.g., MPEG-TS) into MP4 directly into OPFS `assembled.out`.
 * @param {import('../storage/opfs.js').OpfsStagingStore} opfs
 * @param {string} jobId
 * @param {SegmentFileRef[]} videoSegments
 * @returns {Promise<number>}
 */
async function remuxSingleTrackToOpfsMp4(opfs, jobId, videoSegments) {
  const source = createOpfsTrackSource(opfs, jobId, videoSegments);
  const input = new Input({ source, formats: ALL_FORMATS });
  const opfsTarget = await createOpfsStreamTarget(opfs, jobId, ASSEMBLED_OUTPUT_FILENAME);
  try {
    const output = new Output({
      format: new Mp4OutputFormat(),
      target: opfsTarget.target
    });
    const conversion = await Conversion.init({ input, output });
    if (!conversion.isValid) {
      throw new Error('Unsupported codec for MP4 remux');
    }
    await conversion.execute();
    opfsTarget.ensureClosed();
    const size = opfsTarget.getBytesWritten();
    if (size <= 0) throw new Error('Empty remuxed MP4 output');
    return size;
  } catch (err) {
    opfsTarget.ensureClosed();
    throw err;
  } finally {
    try {
      input.dispose();
    } catch {
      // ignore
    }
  }
}

/**
 * Mux separate OPFS video and audio tracks into one MP4 or WebM file directly in OPFS `assembled.out`.
 * @param {import('../storage/opfs.js').OpfsStagingStore} opfs
 * @param {string} jobId
 * @param {SegmentFileRef[]} videoSegments
 * @param {SegmentFileRef[]} audioSegments
 * @param {string} preferredExt
 * @returns {Promise<{ sizeBytes: number, ext: string }>}
 */
async function muxDualTracksToOpfs(opfs, jobId, videoSegments, audioSegments, preferredExt) {
  const vSource = createOpfsTrackSource(opfs, jobId, videoSegments);
  const aSource = createOpfsTrackSource(opfs, jobId, audioSegments);
  const vInput = new Input({ source: vSource, formats: ALL_FORMATS });
  const aInput = new Input({ source: aSource, formats: ALL_FORMATS });
  const opfsTarget = await createOpfsStreamTarget(opfs, jobId, ASSEMBLED_OUTPUT_FILENAME);

  try {
    const vTrack = await vInput.getPrimaryVideoTrack();
    const aTrack = await aInput.getPrimaryAudioTrack();
    if (!vTrack || !aTrack || !vTrack.codec || !aTrack.codec) {
      throw new Error('Could not locate primary video and audio tracks for muxing');
    }

    const useWebm = preferredExt === 'webm' || vTrack.codec === 'vp8' || vTrack.codec === 'vp9';
    const output = new Output({
      format: useWebm ? new WebMOutputFormat() : new Mp4OutputFormat(),
      target: opfsTarget.target
    });

    const vPacketSource = new EncodedVideoPacketSource(vTrack.codec);
    const aPacketSource = new EncodedAudioPacketSource(aTrack.codec);
    output.addVideoTrack(vPacketSource);
    output.addAudioTrack(aPacketSource);
    await output.start();

    const vConfig = await vTrack.getDecoderConfig();
    const aConfig = await aTrack.getDecoderConfig();

    /**
     * @param {any} track
     * @param {any} packetSource
     * @param {any} decoderConfig
     */
    async function pipeTrack(track, packetSource, decoderConfig) {
      const sink = new EncodedPacketSink(track);
      let first = true;
      for await (const packet of sink.packets()) {
        if (first && decoderConfig) {
          await packetSource.add(packet, { decoderConfig });
          first = false;
        } else {
          await packetSource.add(packet);
        }
      }
    }

    await Promise.all([
      pipeTrack(vTrack, vPacketSource, vConfig),
      pipeTrack(aTrack, aPacketSource, aConfig)
    ]);

    await output.finalize();
    opfsTarget.ensureClosed();
    const sizeBytes = opfsTarget.getBytesWritten();
    if (sizeBytes <= 0) throw new Error('Empty muxed output');
    return { sizeBytes, ext: useWebm ? 'webm' : 'mp4' };
  } catch (err) {
    opfsTarget.ensureClosed();
    throw err;
  } finally {
    try {
      vInput.dispose();
    } catch {
      // ignore
    }
    try {
      aInput.dispose();
    } catch {
      // ignore
    }
  }
}

/**
 * Replace a filename's extension cleanly.
 * @param {string} filename
 * @param {string} newExt
 * @returns {string}
 */
function replaceExt(filename, newExt) {
  const cleanExt = newExt.replace(/^\./, '');
  if (/\.[a-z0-9]{2,5}$/i.test(filename)) {
    return filename.replace(/\.[a-z0-9]{2,5}$/i, `.${cleanExt}`);
  }
  return `${filename}.${cleanExt}`;
}

/**
 * Assemble verified OPFS segment files into `assembled.out` in constant RAM:
 *  - Single-track fMP4: streaming OPFS concatenation (exact bytes, zero re-mux overhead).
 *  - Single-track MPEG-TS: streaming MediaBunny MP4 remux; falls back cleanly to streaming `.ts`
 *    concatenation with a visible `fallbackWarning` if the codec cannot be remuxed.
 *  - Dual-track (video + audio): streaming MediaBunny MP4/WebM mux; falls back cleanly to streaming
 *    video-track concatenation with a visible `fallbackWarning` if muxing fails.
 *
 * @param {{
 *   opfs: import('../storage/opfs.js').OpfsStagingStore,
 *   jobId: string,
 *   filename: string,
 *   videoSegments: SegmentFileRef[],
 *   audioSegments?: SegmentFileRef[],
 *   isFmp4?: boolean,
 *   preferredExt?: string,
 *   workerUrl?: string
 * }} opts
 * @returns {Promise<{
 *   outputFileName: string,
 *   finalFilename: string,
 *   sizeBytes: number,
 *   remuxed: boolean,
 *   fallbackWarning: string
 * }>}
 */
export async function assembleSegmentJob(opts) {
  const {
    opfs,
    jobId,
    filename,
    videoSegments,
    audioSegments = [],
    isFmp4 = false,
    preferredExt = 'mp4',
    workerUrl = ''
  } = opts;

  if (workerUrl) {
    globalThis[Symbol.for('mediabunny:workerUrl')] = workerUrl;
  }

  const hasVideo = videoSegments.length > 0;
  const hasAudio = audioSegments.length > 0;

  if (!hasVideo && !hasAudio) {
    throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, 'No verified segments available to assemble');
  }

  // Audio-only segmented stream (e.g., HLS audio-only or DASH audio-only)
  if (!hasVideo && hasAudio) {
    const sizeBytes = await concatenateSegmentsToOpfs(opfs, jobId, audioSegments, ASSEMBLED_OUTPUT_FILENAME);
    return {
      outputFileName: ASSEMBLED_OUTPUT_FILENAME,
      finalFilename: filename,
      sizeBytes,
      remuxed: false,
      fallbackWarning: ''
    };
  }

  // Dual-track (video + audio)
  if (hasVideo && hasAudio) {
    try {
      const merged = await muxDualTracksToOpfs(opfs, jobId, videoSegments, audioSegments, preferredExt);
      const finalFilename = merged.ext === 'webm' && /\.mp4$/i.test(filename)
        ? replaceExt(filename, 'webm')
        : filename;
      return {
        outputFileName: ASSEMBLED_OUTPUT_FILENAME,
        finalFilename,
        sizeBytes: merged.sizeBytes,
        remuxed: true,
        fallbackWarning: ''
      };
    } catch (muxErr) {
      const sizeBytes = await concatenateSegmentsToOpfs(opfs, jobId, videoSegments, ASSEMBLED_OUTPUT_FILENAME);
      const fallbackFilename = isFmp4 ? filename : replaceExt(filename, 'ts');
      const reason = muxErr instanceof Error ? muxErr.message : String(muxErr);
      return {
        outputFileName: ASSEMBLED_OUTPUT_FILENAME,
        finalFilename: fallbackFilename,
        sizeBytes,
        remuxed: false,
        fallbackWarning: `Remux unavailable (${reason}); saved video track cleanly without losing data.`
      };
    }
  }

  // Single-track fMP4 (HLS EXT-X-MAP or single-track DASH fMP4)
  if (isFmp4) {
    const sizeBytes = await concatenateSegmentsToOpfs(opfs, jobId, videoSegments, ASSEMBLED_OUTPUT_FILENAME);
    return {
      outputFileName: ASSEMBLED_OUTPUT_FILENAME,
      finalFilename: filename,
      sizeBytes,
      remuxed: false,
      fallbackWarning: ''
    };
  }

  // Single-track MPEG-TS -> try streaming MediaBunny MP4 remux, fallback to raw .ts
  try {
    const sizeBytes = await remuxSingleTrackToOpfsMp4(opfs, jobId, videoSegments);
    return {
      outputFileName: ASSEMBLED_OUTPUT_FILENAME,
      finalFilename: filename,
      sizeBytes,
      remuxed: true,
      fallbackWarning: ''
    };
  } catch (remuxErr) {
    const sizeBytes = await concatenateSegmentsToOpfs(opfs, jobId, videoSegments, ASSEMBLED_OUTPUT_FILENAME);
    const reason = remuxErr instanceof Error ? remuxErr.message : String(remuxErr);
    return {
      outputFileName: ASSEMBLED_OUTPUT_FILENAME,
      finalFilename: replaceExt(filename, 'ts'),
      sizeBytes,
      remuxed: false,
      fallbackWarning: `MP4 remux unavailable (${reason}); saved raw .ts stream cleanly.`
    };
  }
}
