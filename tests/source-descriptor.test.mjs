// @ts-check
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFormatSelection,
  buildSourceDescriptor,
  compareValidators,
  matchFormatSelection,
  parseSignedUrlParts,
  sanitizeHeadersForPersistence,
  scoreFormatMatch
} from '../src/shared/source-descriptor.js';

describe('source descriptors', () => {
  it('strips cookies and authorization from persisted headers', () => {
    const cleaned = sanitizeHeadersForPersistence({
      Referer: 'https://example.com/watch',
      Origin: 'https://example.com',
      Cookie: 'secret=1',
      Authorization: 'Bearer tok',
      'User-Agent': 'DloaderTest/1.0',
      'X-Custom': 'nope'
    });
    assert.deepEqual(cleaned, {
      referer: 'https://example.com/watch',
      origin: 'https://example.com',
      'user-agent': 'DloaderTest/1.0'
    });
  });

  it('builds a youtube descriptor with video id and format selection (no cookies)', () => {
    const desc = buildSourceDescriptor({
      media: {
        host: 'youtube.com',
        sourceUrl: 'https://www.youtube.com/watch?v=abcdefghijk',
        headers: { referer: 'https://www.youtube.com/', cookie: 'SID=x' }
      },
      format: {
        label: '1080p',
        protocol: 'split',
        ext: 'mp4',
        height: 1080,
        hasVideo: true,
        hasAudio: true,
        url: 'https://googlevideo.com/v',
        audioUrl: 'https://googlevideo.com/a'
      },
      tabId: 42
    });
    assert.equal(desc.extractor, 'youtube');
    assert.equal(desc.params.videoId, 'abcdefghijk');
    assert.equal(desc.params.tabId, 42);
    assert.equal(desc.headers.cookie, undefined);
    assert.equal(desc.formatSelection.height, 1080);
    assert.equal(desc.audioUrl, 'https://googlevideo.com/a');
  });

  it('detects signed URL parts', () => {
    const parts = parseSignedUrlParts('http://127.0.0.1:9/files/x.mp4?token=abc&exp=123');
    assert.ok(parts);
    assert.equal(parts.pathname, '/files/x.mp4');
    assert.equal(parseSignedUrlParts('http://127.0.0.1:9/files/x.mp4'), null);
  });

  it('matches re-extracted formats by height/protocol/label', () => {
    const selection = buildFormatSelection({
      label: '720p',
      protocol: 'direct',
      ext: 'mp4',
      height: 720,
      hasVideo: true,
      hasAudio: true
    });
    const formats = [
      { label: '360p', protocol: 'direct', ext: 'mp4', height: 360, hasVideo: true, hasAudio: true, url: 'u360' },
      { label: '720p', protocol: 'direct', ext: 'mp4', height: 720, hasVideo: true, hasAudio: true, url: 'u720' },
      { label: '1080p', protocol: 'direct', ext: 'mp4', height: 1080, hasVideo: true, hasAudio: true, url: 'u1080' }
    ];
    assert.ok(scoreFormatMatch(formats[1], selection) > scoreFormatMatch(formats[0], selection));
    const matched = matchFormatSelection(formats, selection);
    assert.equal(matched?.url, 'u720');
  });
});

describe('validator compare', () => {
  it('treats matching validators as same file', () => {
    const cmp = compareValidators(
      { contentLength: 1000, etag: '"abc"', lastModified: 'Mon' },
      { contentLength: 1000, etag: 'abc', lastModified: 'Mon' }
    );
    assert.equal(cmp.sameFile, true);
  });

  it('flags size or etag changes without silent restart', () => {
    assert.equal(
      compareValidators({ contentLength: 1000, etag: 'a' }, { contentLength: 2000, etag: 'a' }).sameFile,
      false
    );
    assert.equal(
      compareValidators({ contentLength: 1000, etag: 'a' }, { contentLength: 1000, etag: 'b' }).sameFile,
      false
    );
  });
});
