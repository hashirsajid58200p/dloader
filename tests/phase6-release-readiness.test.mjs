// Phase 6 reproduction tests — Store title, manifest store limits (<= 132-char description),
// honest domain/canonical URL (never pointing to third-party-owned dloader.app),
// real 1280x800 store screenshots, and beta/release checklist docs.
// Written BEFORE fixes per Rule 2; must fail before Phase 6 changes and pass after.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  // PNG signature + IHDR chunk: bytes 16..20 width, 20..24 height (big-endian uint32)
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${filePath} must be a valid PNG`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

test('Phase 6 — Name, store limits, real screenshots, and release readiness', async (t) => {
  await t.test('Bug 1: Store manifests use exact title "Dloader: Video Downloader with Resume", stay on 0.x, and fit Chrome Web Store 132-char description limit', () => {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], {
      cwd: ROOT,
      env: { ...process.env, STORE_BUILD: 'true' },
      stdio: 'pipe'
    });

    for (const target of ['chrome', 'firefox']) {
      const man = JSON.parse(fs.readFileSync(path.join(ROOT, `dist/store/${target}/manifest.json`), 'utf8'));
      assert.equal(man.name, 'Dloader: Video Downloader with Resume', `${target} store manifest name must match Phase 6 store title`);
      assert.match(man.version, /^0\./, 'Version must remain on 0.x until owner approves 1.0');
      assert.ok(
        man.description.length <= 132,
        `${target} manifest description (${man.description.length} chars) exceeds Chrome Web Store 132-char limit`
      );
      assert.match(man.description, /right to (save|download)/i, `${target} manifest description must include rights notice`);
    }
  });

  await t.test('Bug 2: Website metadata does not point canonical/OG links to third-party-owned dloader.app', () => {
    const astroCfg = fs.readFileSync(path.join(ROOT, 'website/astro.config.mjs'), 'utf8');
    const baseLayout = fs.readFileSync(path.join(ROOT, 'website/src/layouts/BaseLayout.astro'), 'utf8');
    assert.doesNotMatch(astroCfg, /https?:\/\/dloader\.app/i, 'astro.config.mjs must not claim third-party-owned dloader.app');
    assert.doesNotMatch(baseLayout, /https?:\/\/dloader\.app/i, 'BaseLayout.astro must not claim third-party-owned dloader.app');
  });

  await t.test('Bug 3: Real 1280x800 PNG store screenshots exist for Chrome Web Store, Edge, and Firefox listings', () => {
    const storeShotsDir = path.join(ROOT, 'docs/screenshots/store');
    assert.equal(fs.existsSync(storeShotsDir), true, 'docs/screenshots/store/ directory must exist');
    const expectedShots = [
      '01-manager-active.png',
      '02-popup-formats.png',
      '03-manager-recovery.png',
      '04-popup-settings.png'
    ];
    for (const name of expectedShots) {
      const full = path.join(storeShotsDir, name);
      assert.equal(fs.existsSync(full), true, `Missing store screenshot: ${name}`);
      const dims = readPngDimensions(full);
      assert.equal(dims.width, 1280, `${name} width must be 1280px for store listings`);
      assert.equal(dims.height, 800, `${name} height must be 800px for store listings`);
      assert.ok(fs.statSync(full).size > 20_000, `${name} must be a non-blank real capture`);
    }
  });

  await t.test('Bug 4: Release checklist and 2-week 10-person beta guide exist with store, trademark, domain, and submission details', () => {
    const checklistPath = path.join(ROOT, 'docs/RELEASE_CHECKLIST.md');
    const betaGuidePath = path.join(ROOT, 'docs/BETA_TEST_GUIDE.md');
    assert.equal(fs.existsSync(checklistPath), true, 'docs/RELEASE_CHECKLIST.md must exist');
    assert.equal(fs.existsSync(betaGuidePath), true, 'docs/BETA_TEST_GUIDE.md must exist');

    const checklist = fs.readFileSync(checklistPath, 'utf8');
    assert.match(checklist, /Dloader: Video Downloader with Resume/);
    assert.match(checklist, /Chrome Web Store/i);
    assert.match(checklist, /Edge/i);
    assert.match(checklist, /Firefox/i);
    assert.match(checklist, /trademark/i);
    assert.match(checklist, /getdloader\.com|dloader\.dev/i);

    const betaGuide = fs.readFileSync(betaGuidePath, 'utf8');
    assert.match(betaGuide, /10\s+(people|testers|beta)/i);
    assert.match(betaGuide, /two\s+weeks|2\s+weeks|14\s+days/i);
  });
});
