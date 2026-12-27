// Phase 5 reproduction tests — Store build (zero YouTube/companion code, minimized permissions,
// rights notice, honest docs/privacy/website).
// Written BEFORE fixes per Rule 2; must fail before Phase 5 changes and pass after.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const FORBIDDEN_STORE_RE =
  /youtube|youtu\.be|googlevideo|ytimg|innertube|youtubei|ytInitialPlayerResponse|companion_enabled|dloader_daemon|dloader_host|nativeMessaging|yt-dlp|aria2c/i;

function walkTextFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTextFiles(full));
    else if (/\.(js|json|html|css|txt|md)$/i.test(entry.name)) out.push(full);
  }
  return out;
}

test('Phase 5 — Store build, permission minimization, and honest docs', async (t) => {
  await t.test('Bug 1: Companion daemon directory and nativeMessaging permission are removed', () => {
    assert.equal(fs.existsSync(path.join(ROOT, 'companion')), false, 'companion/ directory must be removed');
    const baseManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    assert.equal(
      (baseManifest.permissions || []).includes('nativeMessaging'),
      false,
      'manifest.json must not request nativeMessaging'
    );
  });

  await t.test('Bug 2: STORE_BUILD=true produces separate Chrome & Firefox store zips with ZERO YouTube or companion code', () => {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], {
      cwd: ROOT,
      env: { ...process.env, STORE_BUILD: 'true' },
      stdio: 'pipe'
    });

    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const chromeZip = path.join(ROOT, `dist/store/dloader-${pkg.version}-chrome-store.zip`);
    const firefoxZip = path.join(ROOT, `dist/store/dloader-${pkg.version}-firefox-store.zip`);
    assert.equal(fs.existsSync(chromeZip), true, `Expected Chrome store zip at ${chromeZip}`);
    assert.equal(fs.existsSync(firefoxZip), true, `Expected Firefox store zip at ${firefoxZip}`);

    for (const [target, zipPath] of [
      ['chrome', chromeZip],
      ['firefox', firefoxZip]
    ]) {
      const dir = path.join(ROOT, 'dist/store', target);
      assert.equal(fs.existsSync(dir), true, `Expected dist/store/${target}`);
      const files = walkTextFiles(dir);
      assert.ok(files.length >= 6, `Expected built files in dist/store/${target}`);

      const hits = [];
      for (const file of files) {
        const text = fs.readFileSync(file, 'utf8');
        const m = FORBIDDEN_STORE_RE.exec(text);
        if (m) {
          hits.push(`${path.relative(dir, file)}: matched "${m[0]}"`);
        }
      }
      assert.deepEqual(hits, [], `Store build (${target}) must contain ZERO YouTube or companion code/wording`);

      // Also scan every entry inside the actual packaged .zip archive directly
      const zipEntries = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' })
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      assert.ok(zipEntries.length >= 6, `Expected packaged files in ${path.basename(zipPath)}`);
      const zipHits = [];
      for (const entry of zipEntries) {
        if (FORBIDDEN_STORE_RE.test(entry)) {
          zipHits.push(`${entry}: forbidden filename`);
        }
        if (/\.(js|json|html|css|txt|md)$/i.test(entry)) {
          const content = execFileSync('unzip', ['-p', zipPath, entry], {
            encoding: 'utf8',
            maxBuffer: 16 * 1024 * 1024
          });
          const m = FORBIDDEN_STORE_RE.exec(content);
          if (m) zipHits.push(`${entry} (zip): matched "${m[0]}"`);
        }
      }
      assert.deepEqual(zipHits, [], `Store zip (${path.basename(zipPath)}) must contain ZERO YouTube or companion code/wording`);
    }

    // Verify Chrome & Firefox store manifests have minimized permissions and no YouTube hosts
    const chromeMan = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist/store/chrome/manifest.json'), 'utf8'));
    assert.equal(chromeMan.permissions.includes('nativeMessaging'), false);
    assert.equal(chromeMan.permissions.includes('scripting'), false, 'Store build must not request unused scripting permission');
    assert.equal(chromeMan.permissions.includes('declarativeNetRequest'), false, 'Chrome store build should use declarativeNetRequestWithHostAccess only');
    assert.equal(chromeMan.permissions.includes('declarativeNetRequestWithHostAccess'), true);
    assert.equal((chromeMan.host_permissions || []).includes('<all_urls>'), false, 'Narrow <all_urls> to http://*/* and https://*/*');

    const ffMan = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist/store/firefox/manifest.json'), 'utf8'));
    assert.equal(ffMan.permissions.includes('nativeMessaging'), false);
    assert.equal(ffMan.permissions.includes('scripting'), false);
    assert.equal(ffMan.permissions.includes('offscreen'), false);
  });

  await t.test('Bug 3: Rights notice present in extension UI, Privacy Policy, README, and website', () => {
    const requiredFiles = [
      'popup.html',
      'manager.html',
      'PRIVACY.md',
      'README.md',
      'website/src/pages/privacy.astro'
    ];
    for (const rel of requiredFiles) {
      const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.match(
        txt,
        /right to save|permission to save|rights to download/i,
        `${rel} must state that users must only download content they have the right to save`
      );
    }
  });

  await t.test('Bug 4: Privacy policy, README, and website contain no companion/nativeMessaging or unproven YouTube/320k/528 claims', () => {
    const docFiles = [
      'PRIVACY.md',
      'README.md',
      'website/src/pages/index.astro',
      'website/src/pages/privacy.astro',
      'website/src/pages/download.astro',
      'website/src/components/FeatureBento.tsx',
      'website/src/components/FaqAccordion.tsx'
    ];
    for (const rel of docFiles) {
      const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.doesNotMatch(txt, /nativeMessaging|companion_enabled|dloader_daemon/i, `${rel} must not mention removed companion/nativeMessaging`);
      assert.doesNotMatch(txt, /320k MP3|320 kbps MP3/i, `${rel} must not make unproven 320k MP3 upsampling claims`);
      assert.doesNotMatch(txt, /528\/528 Chaos Proven/i, `${rel} must not market fixture-only 528/528 chaos as proven real-world metric`);
    }
    const siteIndex = fs.readFileSync(path.join(ROOT, 'website/src/pages/index.astro'), 'utf8');
    assert.doesNotMatch(siteIndex, /youtube-4k\.png|YouTube 4K UHD/i, 'Public website must not advertise YouTube downloading');
  });
});
