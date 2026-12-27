import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FIREFOX_EXTENSION_ID } from '../src/shared/constants.js';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const baseManifest = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));

const STORE_BUILD = process.env.STORE_BUILD === '1' || process.env.STORE_BUILD === 'true';
const DIST_ROOT = path.resolve('dist');
const OUT_ROOT = STORE_BUILD ? path.join(DIST_ROOT, 'store') : DIST_ROOT;
const CHROME_DIR = path.join(OUT_ROOT, 'chrome');
const FIREFOX_DIR = path.join(OUT_ROOT, 'firefox');
const CHROME_ZIP_OUT = path.join(OUT_ROOT, `dloader-${pkg.version}-chrome-store.zip`);
const FIREFOX_ZIP_OUT = process.env.DLOADER_FIREFOX_OUT
  ? path.resolve(process.env.DLOADER_FIREFOX_OUT)
  : STORE_BUILD
    ? path.join(OUT_ROOT, `dloader-${pkg.version}-firefox-store.zip`)
    : path.join(DIST_ROOT, `dloader-${pkg.version}-firefox.zip`);

const sharedEntries = [
  { in: 'src/content/index.js', out: 'content.js' },
  { in: STORE_BUILD ? 'src/content/page-hook-store.js' : 'src/content/page-hook.js', out: 'page-hook.js' },
  { in: 'src/popup/index.js', out: 'popup.js' },
  { in: 'src/engine/worker.js', out: 'engine.worker.js' }
];

const BUILD_STAMP = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
const YOUTUBE_STUB_PATH = path.resolve('scripts/store-stubs/youtube-stub.js');

const storeStripPlugin = {
  name: 'dloader-store-strip',
  setup(build) {
    if (!STORE_BUILD) return;
    build.onResolve({ filter: /(?:^|\/)youtube\.js$/ }, () => ({
      path: YOUTUBE_STUB_PATH
    }));
  }
};

async function bundleFile(entryPoint, outfile, define = {}) {
  await esbuild.build({
    entryPoints: [entryPoint],
    outfile,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome116', 'firefox128'],
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    plugins: [storeStripPlugin],
    define: {
      __STORE_BUILD__: STORE_BUILD ? 'true' : 'false',
      __BUILD_STAMP__: JSON.stringify(BUILD_STAMP),
      ...define
    }
  });
}

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

function buildChromeManifest(manifest) {
  const cm = structuredClone(manifest);
  cm.version = pkg.version;
  cm.permissions = (cm.permissions || []).filter(
    (p) => p !== 'nativeMessaging' && p !== 'declarativeNetRequest'
  );
  if (STORE_BUILD) {
    cm.permissions = cm.permissions.filter((p) => p !== 'scripting');
    if (Array.isArray(cm.content_scripts)) {
      cm.content_scripts = cm.content_scripts.map((cs) => ({
        ...cs,
        matches: (cs.matches || []).filter((m) => !/youtube\.com|youtu\.be/i.test(m))
      }));
    }
  }
  return cm;
}

function buildFirefoxManifest(chromeManifest) {
  const ff = structuredClone(chromeManifest);
  ff.version = pkg.version;
  ff.permissions = (ff.permissions || []).filter(
    (p) =>
      p !== 'offscreen' &&
      p !== 'declarativeNetRequest' &&
      p !== 'declarativeNetRequestWithHostAccess' &&
      p !== 'nativeMessaging'
  );
  if (STORE_BUILD) {
    ff.permissions = ff.permissions.filter((p) => p !== 'scripting');
  }
  // Firefox MV3 still allows blocking webRequest — needed to inject Referer/Origin on
  // moz-extension Worker fetches where DNR modifyHeaders often does not apply.
  if (!ff.permissions.includes('webRequestBlocking')) {
    ff.permissions.push('webRequestBlocking');
  }
  ff.host_permissions = ['http://*/*', 'https://*/*'];
  ff.background = { scripts: ['background.js'] };
  ff.browser_specific_settings = {
    gecko: {
      id: FIREFOX_EXTENSION_ID,
      strict_min_version: '128.0',
      data_collection_permissions: { required: ['none'] }
    }
  };
  if (Array.isArray(ff.content_scripts)) {
    ff.content_scripts = ff.content_scripts.map((cs) => ({
      ...cs,
      matches: (cs.matches || [])
        .filter((m) => !STORE_BUILD || !/youtube\.com|youtu\.be/i.test(m))
        .flatMap((m) => (m === '<all_urls>' ? ['http://*/*', 'https://*/*'] : [m]))
    }));
  }
  if (Array.isArray(ff.web_accessible_resources)) {
    ff.web_accessible_resources = ff.web_accessible_resources.map((war) => ({
      ...war,
      matches: ['http://*/*', 'https://*/*']
    }));
  }
  return ff;
}

function copyCommonAssets(targetDir, htmlFiles) {
  const cssSrc = path.join(DIST_ROOT, 'styles.css');
  if (fs.existsSync(cssSrc)) {
    fs.copyFileSync(cssSrc, path.join(targetDir, 'styles.css'));
  }
  const workerSrc = path.resolve('node_modules/mediabunny/dist/bundles/mediabunny.worker.js');
  if (fs.existsSync(workerSrc)) {
    fs.copyFileSync(workerSrc, path.join(targetDir, 'mediabunny.worker.js'));
  }
  for (const file of htmlFiles) {
    if (fs.existsSync(file)) {
      fs.copyFileSync(file, path.join(targetDir, file));
    }
  }
  copyDirRecursive('icons', path.join(targetDir, 'icons'));
  copyDirRecursive('images', path.join(targetDir, 'images'));
}

async function build() {
  fs.rmSync(CHROME_DIR, { recursive: true, force: true });
  fs.rmSync(FIREFOX_DIR, { recursive: true, force: true });
  fs.mkdirSync(CHROME_DIR, { recursive: true });
  fs.mkdirSync(FIREFOX_DIR, { recursive: true });

  // 1. Build shared entrypoints into Chrome dir, then mirror to Firefox dir
  for (const e of sharedEntries) {
    const outPath = path.join(CHROME_DIR, e.out);
    await bundleFile(e.in, outPath);
    fs.copyFileSync(outPath, path.join(FIREFOX_DIR, e.out));
  }

  // 2. Chrome-specific bundles (Offscreen Document + SW)
  await bundleFile('src/background/index.js', path.join(CHROME_DIR, 'background.js'), { __IS_FIREFOX__: 'false' });
  await bundleFile('src/manager/index.js', path.join(CHROME_DIR, 'manager.js'), { __IS_FIREFOX__: 'false' });
  await bundleFile('src/offscreen/index.js', path.join(CHROME_DIR, 'offscreen.js'), { __IS_FIREFOX__: 'false' });
  copyCommonAssets(CHROME_DIR, ['popup.html', 'manager.html', 'offscreen.html']);
  const chromeManifest = buildChromeManifest(baseManifest);
  fs.writeFileSync(
    path.join(CHROME_DIR, 'manifest.json'),
    JSON.stringify(chromeManifest, null, 2) + '\n'
  );

  // 3. Firefox-specific bundles (Event Page + Persistent Manager Worker Host)
  await bundleFile('src/background/index.js', path.join(FIREFOX_DIR, 'background.js'), { __IS_FIREFOX__: 'true' });
  await bundleFile('src/manager/index.js', path.join(FIREFOX_DIR, 'manager.js'), { __IS_FIREFOX__: 'true' });
  copyCommonAssets(FIREFOX_DIR, ['popup.html', 'manager.html']);
  fs.writeFileSync(
    path.join(FIREFOX_DIR, 'manifest.json'),
    JSON.stringify(buildFirefoxManifest(chromeManifest), null, 2) + '\n'
  );

  // 4. Zip packages
  fs.mkdirSync(path.dirname(FIREFOX_ZIP_OUT), { recursive: true });
  if (fs.existsSync(FIREFOX_ZIP_OUT)) fs.unlinkSync(FIREFOX_ZIP_OUT);
  execFileSync('zip', ['-rq', FIREFOX_ZIP_OUT, '.'], { cwd: FIREFOX_DIR });

  if (STORE_BUILD) {
    if (fs.existsSync(CHROME_ZIP_OUT)) fs.unlinkSync(CHROME_ZIP_OUT);
    execFileSync('zip', ['-rq', CHROME_ZIP_OUT, '.'], { cwd: CHROME_DIR });
  }

  console.log(`Dloader build complete (STORE_BUILD=${STORE_BUILD}).`);
  console.log(`  Chrome unpacked -> ${CHROME_DIR}`);
  console.log(`  Firefox unpacked -> ${FIREFOX_DIR}`);
  if (STORE_BUILD) {
    console.log(`  Chrome store zip -> ${CHROME_ZIP_OUT}`);
  }
  console.log(`  Firefox zip -> ${FIREFOX_ZIP_OUT}`);
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
