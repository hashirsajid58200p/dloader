import esbuild from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const baseManifest = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));

const commonEntries = [
  { in: 'src/content/index.js', out: 'content.js' },
  { in: 'src/content/page-hook.js', out: 'page-hook.js' },
  { in: 'src/popup/index.js', out: 'popup.js' },
  { in: 'src/manager/index.js', out: 'manager.js' }
];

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
    define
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

function buildFirefoxManifest(chromeManifest) {
  const ff = structuredClone(chromeManifest);
  ff.version = pkg.version;
  ff.permissions = (ff.permissions || []).filter(
    (p) => p !== 'offscreen' && p !== 'declarativeNetRequestWithHostAccess'
  );
  ff.host_permissions = ['http://*/*', 'https://*/*'];
  ff.background = { scripts: ['background.js'] };
  ff.browser_specific_settings = {
    gecko: {
      id: 'dloader@local.extension',
      strict_min_version: '128.0',
      data_collection_permissions: { required: ['none'] }
    }
  };
  if (Array.isArray(ff.content_scripts)) {
    ff.content_scripts = ff.content_scripts.map((cs) => ({
      ...cs,
      matches: cs.matches.map((m) => (m === '<all_urls>' ? 'http://*/*' : m)).concat(
        cs.matches.includes('<all_urls>') ? ['https://*/*'] : []
      )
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

async function build() {
  for (const e of commonEntries) {
    await bundleFile(e.in, e.out);
  }
  await bundleFile('src/background/index.js', 'background.js', { __IS_FIREFOX__: 'false' });
  await bundleFile('src/offscreen/index.js', 'offscreen.js');

  const workerSrc = path.resolve('node_modules/mediabunny/dist/bundles/mediabunny.worker.js');
  if (fs.existsSync(workerSrc)) {
    fs.copyFileSync(workerSrc, path.resolve('mediabunny.worker.js'));
  }

  // Build & export Firefox MV3 package directly to ~/Videos/dloader-<version>-firefox.zip
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dloader-firefox-'));
  try {
    await bundleFile('src/background/index.js', path.join(stageDir, 'background.js'), {
      __IS_FIREFOX__: 'true'
    });

    const staticFiles = [
      'content.js',
      'page-hook.js',
      'popup.html',
      'popup.js',
      'manager.html',
      'manager.js',
      'styles.css',
      'mediabunny.worker.js'
    ];
    for (const file of staticFiles) {
      if (fs.existsSync(file)) {
        fs.copyFileSync(file, path.join(stageDir, file));
      }
    }
    copyDirRecursive('icons', path.join(stageDir, 'icons'));
    copyDirRecursive('images', path.join(stageDir, 'images'));

    const ffManifest = buildFirefoxManifest(baseManifest);
    fs.writeFileSync(path.join(stageDir, 'manifest.json'), JSON.stringify(ffManifest, null, 2));

    const userHome = `/home/${os.userInfo().username}`;
    const videosDir = fs.existsSync(path.join(userHome, 'Videos'))
      ? path.join(userHome, 'Videos')
      : path.join(os.homedir(), 'Videos');
    fs.mkdirSync(videosDir, { recursive: true });
    const zipPath = path.join(videosDir, `dloader-${pkg.version}-firefox.zip`);
    if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);

    execFileSync('zip', ['-rq', zipPath, '.'], { cwd: stageDir });
    console.log(`Dloader build complete. Exported Firefox zip -> ${zipPath}`);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
