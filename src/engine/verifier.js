// @ts-check
// Constant-RAM Post-Assembly & Post-Download Media Verifier.
// Enforces Rule 3: a file is NEVER marked "completed" until its byte/segment integrity,
// container structure, expected audio/video tracks, duration vs manifest, and start/end
// packets are verified cleanly.

import { ALL_FORMATS, CustomSource, EncodedPacketSink, Input } from 'mediabunny';
import { DloaderError, ERROR_CODES } from '../shared/errors.js';
import { assertNotErrorPayloadBytes, isMediaFilename } from './media-guard.js';

/**
 * Create a bounded-RAM MediaBunny CustomSource backed directly by an OPFS staged file.
 * @param {import('../storage/opfs.js').OpfsStagingStore} opfs
 * @param {string} jobId
 * @param {string} fileName
 * @param {number} totalSize
 */
function createOpfsFileSource(opfs, jobId, fileName, totalSize) {
  return new CustomSource({
    maxCacheSize: 4 * 1024 * 1024,
    prefetchProfile: 'fileSystem',
    getSize: () => totalSize,
    async read(start, end) {
      const clampedStart = Math.max(0, start);
      const clampedEnd = Math.min(totalSize, end);
      const wanted = clampedEnd - clampedStart;
      if (wanted <= 0) return new Uint8Array(0);
      return await opfs.readSegmentSlice(jobId, fileName, clampedStart, wanted);
    }
  });
}

/**
 * Verify that a track exposes readable encoded packets at both the start and end of the stream.
 * @param {any} track
 * @param {string} trackLabel
 * @param {number} durationSec
 */
async function verifyTrackDecodeEndpoints(track, trackLabel, durationSec) {
  const sink = new EncodedPacketSink(track);
  const firstPacket = await sink.getFirstPacket();
  if (!firstPacket || !firstPacket.data || firstPacket.data.byteLength <= 0) {
    throw new DloaderError(
      ERROR_CODES.STORAGE_CORRUPT,
      `Verification failed: ${trackLabel} track has no readable start packet`
    );
  }

  // Probe near the end of the track to catch mid-file / tail corruption or truncation
  if (Number.isFinite(durationSec) && durationSec > 0.5) {
    const probeTs = Math.max(0, durationSec - 0.5);
    const tailPacket = await sink.getPacket(probeTs).catch(() => null);
    if (!tailPacket || !tailPacket.data || tailPacket.data.byteLength <= 0) {
      // Fallback: check key packet at or before end timestamp
      const tailKey = await sink.getKeyPacket(probeTs).catch(() => null);
      if (!tailKey || !tailKey.data || tailKey.data.byteLength <= 0) {
        throw new DloaderError(
          ERROR_CODES.STORAGE_CORRUPT,
          `Verification failed: ${trackLabel} track is unreadable near end (${probeTs.toFixed(1)}s)`
        );
      }
    }
  }
}

/**
 * Verify a staged OPFS media file (assembled HLS/DASH/split OR direct Range download)
 * before allowing the job to transition to handoff/completed.
 *
 * Checks:
 *  1. Non-zero file size & exact size match when `expectedSizeBytes` is specified.
 *  2. Leading bytes are not an HTML/XML/JSON error page.
 *  3. Container parses cleanly via MediaBunny (`ftyp`/`moov`, WebM EBML, MKV, MPEG-TS, MP3, OGG).
 *  4. Expected video and/or audio tracks are present with recognized codecs.
 *  5. Duration matches manifest `expectedDurationSec` within safe tolerance (`max(2s, 8%)`).
 *  6. Start and end packets of every present track read cleanly.
 *
 * @param {{
 *   opfs: import('../storage/opfs.js').OpfsStagingStore,
 *   jobId: string,
 *   fileName: string,
 *   displayFilename: string,
 *   expectedSizeBytes?: number | null,
 *   expectedVideo?: boolean,
 *   expectedAudio?: boolean,
 *   expectedDurationSec?: number | null,
 *   requireMediaParse?: boolean
 * }} opts
 * @returns {Promise<{
 *   ok: true,
 *   sizeBytes: number,
 *   durationSec: number | null,
 *   hasVideo: boolean,
 *   hasAudio: boolean,
 *   videoCodec: string | null,
 *   audioCodec: string | null
 * }>}
 */
export async function verifyStagedMediaFile(opts) {
  const {
    opfs,
    jobId,
    fileName,
    displayFilename,
    expectedSizeBytes = null,
    expectedVideo = false,
    expectedAudio = false,
    expectedDurationSec = null,
    requireMediaParse = true
  } = opts;

  const stagedFile = await opfs.getStagedFile(jobId, fileName);
  const sizeBytes = stagedFile.size;
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    throw new DloaderError(ERROR_CODES.STORAGE_CORRUPT, 'Verification failed: output file is empty (0 bytes)');
  }
  if (expectedSizeBytes != null && expectedSizeBytes > 0 && sizeBytes !== expectedSizeBytes) {
    throw new DloaderError(
      ERROR_CODES.STORAGE_CORRUPT,
      `Verification failed: file size mismatch (expected ${expectedSizeBytes} bytes, got ${sizeBytes})`
    );
  }

  // Always inspect leading bytes to block HTML/XML/JSON error pages
  const headBytes = await opfs.readSegmentSlice(jobId, fileName, 0, Math.min(512, sizeBytes));
  assertNotErrorPayloadBytes(headBytes, `Verification (${displayFilename})`);

  if (!requireMediaParse && !isMediaFilename(displayFilename)) {
    return {
      ok: true,
      sizeBytes,
      durationSec: null,
      hasVideo: false,
      hasAudio: false,
      videoCodec: null,
      audioCodec: null
    };
  }

  const source = createOpfsFileSource(opfs, jobId, fileName, sizeBytes);
  const input = new Input({ source, formats: ALL_FORMATS });

  try {
    const [vTrack, aTrack, rawDuration] = await Promise.all([
      input.getPrimaryVideoTrack(),
      input.getPrimaryAudioTrack(),
      input.computeDuration().catch(() => NaN)
    ]);

    const hasVideo = Boolean(vTrack && vTrack.codec);
    const hasAudio = Boolean(aTrack && aTrack.codec);
    const durationSec = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : null;

    if (!hasVideo && !hasAudio) {
      throw new DloaderError(
        ERROR_CODES.STORAGE_CORRUPT,
        `Verification failed: "${displayFilename}" contains no playable audio or video tracks`
      );
    }
    if (expectedVideo && !hasVideo) {
      throw new DloaderError(
        ERROR_CODES.STORAGE_CORRUPT,
        `Verification failed: expected video track is missing in "${displayFilename}"`
      );
    }
    if (expectedAudio && !hasAudio) {
      throw new DloaderError(
        ERROR_CODES.STORAGE_CORRUPT,
        `Verification failed: expected audio track is missing in "${displayFilename}"`
      );
    }

    if (expectedDurationSec != null && expectedDurationSec >= 2) {
      if (durationSec == null) {
        throw new DloaderError(
          ERROR_CODES.STORAGE_CORRUPT,
          `Verification failed: unable to read duration for "${displayFilename}" (manifest expected ${expectedDurationSec.toFixed(1)}s)`
        );
      }
      const toleranceSec = Math.max(2.0, expectedDurationSec * 0.08);
      if (Math.abs(durationSec - expectedDurationSec) > toleranceSec) {
        throw new DloaderError(
          ERROR_CODES.STORAGE_CORRUPT,
          `Verification failed: duration mismatch (manifest ${expectedDurationSec.toFixed(1)}s vs assembled ${durationSec.toFixed(1)}s)`
        );
      }
    }

    if (vTrack && hasVideo) {
      await verifyTrackDecodeEndpoints(vTrack, 'video', durationSec || 0);
    }
    if (aTrack && hasAudio) {
      await verifyTrackDecodeEndpoints(aTrack, 'audio', durationSec || 0);
    }

    return {
      ok: true,
      sizeBytes,
      durationSec,
      hasVideo,
      hasAudio,
      videoCodec: vTrack?.codec || null,
      audioCodec: aTrack?.codec || null
    };
  } catch (err) {
    if (err instanceof DloaderError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new DloaderError(
      ERROR_CODES.STORAGE_CORRUPT,
      `Verification failed: corrupt or unreadable media container (${msg})`,
      { cause: err }
    );
  } finally {
    try {
      input.dispose();
    } catch {
      // ignore
    }
  }
}
