import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const entries = [
  { in: 'src/background/index.js', out: 'background.js', format: 'iife' },
  { in: 'src/content/index.js', out: 'content.js', format: 'iife' },
  { in: 'src/content/page-hook.js', out: 'page-hook.js', format: 'iife' },
  { in: 'src/offscreen/index.js', out: 'offscreen.js', format: 'iife' },
  { in: 'src/popup/index.js', out: 'popup.js', format: 'iife' }
];

async function build() {
  for (const entry of entries) {
    await esbuild.build({
      entryPoints: [entry.in],
      outfile: entry.out,
      bundle: true,
      format: entry.format,
      platform: 'browser',
      target: ['chrome116'],
      minify: true,
      sourcemap: false,
      legalComments: 'none'
    });
  }

  // Copy local Mediabunny worker for strict MV3 CSP compliance (no blob: workers)
  const workerSrc = path.resolve('node_modules/mediabunny/dist/bundles/mediabunny.worker.js');
  const workerDst = path.resolve('mediabunny.worker.js');
  if (fs.existsSync(workerSrc)) {
    fs.copyFileSync(workerSrc, workerDst);
  }

  console.log('Dloader JS bundle build complete.');
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
