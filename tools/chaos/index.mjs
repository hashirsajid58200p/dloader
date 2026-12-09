// @ts-check
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createTestServer } from '../testserver/index.mjs';
import { computeDeterministicSha256 } from '../testserver/generator.mjs';
import { createChaosProxy } from './proxy.mjs';
import { FirefoxRdpClient } from './firefox-rdp.mjs';
import {
  PHASE7_FAULTS,
  buildPhase7Matrix,
  buildRandomizedPlan,
  bytesForType,
  classOf
} from './phase7-plan.mjs';

const REPO_ROOT = path.resolve(new URL('../../', import.meta.url).pathname);
const FIREFOX_EXT_ID = 'dloader@local.extension';

const ALL_FAULTS = [
  'none',
  'sigkill',
  'close',
  'window-close',
  'host-respawn',
  'offline',
  'proxy-kill',
  'drop',
  'stall',
  'slow',
  'expire',
  'etag-change',
  'no-range',
  'throttle',
  'http-503',
  'disk-quota'
];

/**
 * Allocate an ephemeral free localhost TCP port.
 * @returns {Promise<number>}
 */
function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

/**
 * Compute streaming SHA-256 of a file on disk (constant RAM).
 * @param {string} filePath
 * @returns {Promise<{ sha256: string, size: number }>}
 */
async function hashFile(filePath) {
  const stat = await fs.promises.stat(filePath);
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', (c) => hash.update(c));
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  return { sha256: hash.digest('hex'), size: stat.size };
}

/**
 * Find all PIDs whose command line references `marker` (e.g. a unique profile dir).
 * @param {string} marker
 * @returns {number[]}
 */
function findPidsByMarker(marker) {
  try {
    const out = execFileSync('pgrep', ['-f', marker], { encoding: 'utf8' });
    return out
      .split(/\r?\n/)
      .map((s) => Number.parseInt(s.trim(), 10))
      .filter((pid) => Number.isFinite(pid) && pid > 1 && pid !== process.pid);
  } catch {
    return [];
  }
}

/**
 * Send SIGKILL to all processes matching the unique browser profile directory.
 * @param {string} profileDir
 * @returns {number}
 */
function sigkillProfileProcesses(profileDir) {
  const pids = findPidsByMarker(profileDir);
  let killed = 0;
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL');
      killed++;
    } catch {
      // already dead
    }
  }
  return killed;
}

/**
 * Find the built Firefox extension zip.
 * @returns {string | null}
 */
function findFirefoxZip() {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const zipName = `dloader-${pkg.version}-firefox.zip`;
  const candidates = [
    path.join(REPO_ROOT, 'dist', zipName),
    path.join(REPO_ROOT, zipName),
    path.join(`/home/${os.userInfo().username}`, 'Videos', zipName),
    path.join(os.homedir(), 'Videos', zipName)
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

/**
 * Locate the Chromium unpacked extension directory (`dist/chrome` if present, else repo root).
 * @returns {string}
 */
function findChromeExtDir() {
  const distChrome = path.join(REPO_ROOT, 'dist', 'chrome');
  if (fs.existsSync(path.join(distChrome, 'manifest.json'))) return distChrome;
  return REPO_ROOT;
}

/**
 * Pre-configure Chromium Preferences so chrome.downloads saves directly into `downloadDir`.
 * @param {string} profileDir
 * @param {string} downloadDir
 */
function seedChromeProfilePrefs(profileDir, downloadDir) {
  const defaultDir = path.join(profileDir, 'Default');
  fs.mkdirSync(defaultDir, { recursive: true });
  const prefsPath = path.join(defaultDir, 'Preferences');
  let prefs = {};
  if (fs.existsSync(prefsPath)) {
    try {
      prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    } catch {
      prefs = {};
    }
  }
  prefs.download = {
    ...(prefs.download || {}),
    default_directory: downloadDir,
    directory_upgrade: true,
    prompt_for_download: false
  };
  prefs.savefile = { ...(prefs.savefile || {}), default_directory: downloadDir };
  fs.writeFileSync(prefsPath, JSON.stringify(prefs));
}

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Launch Chromium or Firefox persistent context with Dloader loaded.
 * Returns a uniform session facade (`sendRuntimeMessage`, `readQueue`, `findDownloadPath`, `setOffline`, `close`).
 *
 * @param {{
 *   playwright: any,
 *   browserName: 'chromium' | 'firefox',
 *   profileDir: string,
 *   downloadDir: string,
 *   ffUnpackedDir: string,
 *   proxyUrl: string,
 *   proxyPort: number
 * }} opts
 */
async function launchBrowserWithExtension({ playwright, browserName, profileDir, downloadDir, ffUnpackedDir, proxyUrl, proxyPort }) {
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(downloadDir, { recursive: true });

  if (browserName === 'chromium') {
    const extDir = findChromeExtDir();
    seedChromeProfilePrefs(profileDir, downloadDir);
    const shortTmp = os.tmpdir().length > 40 ? '/tmp' : os.tmpdir();
    // Must use Playwright Chromium / Chrome for Testing — branded Chrome 137+ removed --load-extension.
    const exe = (() => {
      try {
        const p = playwright.chromium.executablePath();
        return p && fs.existsSync(p) ? p : '';
      } catch {
        return '';
      }
    })();
    if (!exe) {
      throw new Error(
        'Playwright Chromium/Chrome for Testing not installed. Run: npx playwright install chromium'
      );
    }
    const context = await playwright.chromium.launchPersistentContext(profileDir, {
      headless: false,
      executablePath: exe,
      downloadsPath: downloadDir,
      acceptDownloads: true,
      // Playwright defaults include --disable-extensions; that blocks MV3 load.
      ignoreDefaultArgs: ['--disable-extensions'],
      env: { ...process.env, TMPDIR: shortTmp },
      args: [
        '--headless=new',
        `--disable-extensions-except=${extDir}`,
        `--load-extension=${extDir}`,
        `--proxy-server=${proxyUrl}`,
        '--proxy-bypass-list=<-loopback>',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking'
      ]
    });

    let sw = context.serviceWorkers()[0];
    if (!sw) {
      sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    }
    const extId = new URL(sw.url()).hostname;
    const managerUrl = `chrome-extension://${extId}/manager.html`;
    let page = context.pages()[0] || await context.newPage();
    await page.goto(managerUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });

    async function ensureManagerPage() {
      if (page && !page.isClosed()) {
        try {
          if (page.url().includes('manager.html')) return page;
        } catch {
          // fall through and reopen
        }
      }
      page = await context.newPage();
      await page.goto(managerUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
      return page;
    }

    return {
      context,
      browserName,
      managerUrl,
      async sendRuntimeMessage(payload) {
        const p = await ensureManagerPage();
        return await p.evaluate(
          (msg) => new Promise((resolve) => {
            chrome.runtime.sendMessage(msg, (r) => resolve(r || null));
          }),
          payload
        );
      },
      async sendHostMessage(payload) {
        const p = await ensureManagerPage();
        return await p.evaluate(
          (msg) => new Promise((resolve) => {
            chrome.runtime.sendMessage({ target: 'engine_host', ...msg }, (r) => resolve(r || null));
          }),
          payload
        );
      },
      async readQueue() {
        try {
          const p = await ensureManagerPage();
          return await p.evaluate(async () => {
            const idxRes = await chrome.storage.local.get('job_index');
            if (Array.isArray(idxRes.job_index) && idxRes.job_index.length > 0) {
              const keys = idxRes.job_index.map((id) => `job_${id}`);
              const items = await chrome.storage.local.get(keys);
              return idxRes.job_index.map((id) => items[`job_${id}`]).filter(Boolean);
            }
            const res = await chrome.storage.session.get('dloader_queue');
            return Array.isArray(res.dloader_queue) ? res.dloader_queue : [];
          });
        } catch {
          return [];
        }
      },
      async findDownloadPath(downloadId) {
        if (downloadId == null) return null;
        try {
          const p = await ensureManagerPage();
          return await p.evaluate(async (id) => {
            const [item] = await chrome.downloads.search({ id });
            return item?.filename || null;
          }, downloadId);
        } catch {
          return null;
        }
      },
      async setOffline(offline) {
        await context.setOffline(offline);
      },
      async closeManagerWindow() {
        const pages = context.pages().slice();
        for (const p of pages) {
          if (!p.isClosed()) await p.close().catch(() => {});
        }
        page = /** @type {any} */ (null);
      },
      async reopenManager() {
        await ensureManagerPage();
      },
      async killEngineHost() {
        const p = await ensureManagerPage();
        await p.evaluate(async () => {
          if (chrome.offscreen?.closeDocument) {
            await chrome.offscreen.closeDocument().catch(() => {});
          }
          // Expire heartbeat so ensureEngineHost / watchdog treat the host as dead immediately.
          await chrome.storage.session.remove('dloader_engine_host');
        });
      },
      async close() {
        await context.close().catch(() => {});
      }
    };
  }

  // Firefox persistent context + RDP temporary addon loader
  const rdpPort = await getFreePort();
  const context = await playwright.firefox.launchPersistentContext(profileDir, {
    headless: true,
    downloadsPath: downloadDir,
    acceptDownloads: true,
    args: ['-start-debugger-server', String(rdpPort)],
    firefoxUserPrefs: {
      'devtools.debugger.remote-enabled': true,
      'devtools.debugger.prompt-connection': false,
      'devtools.chrome.enabled': true,
      'xpinstall.signatures.required': false,
      'browser.download.folderList': 2,
      'browser.download.dir': downloadDir,
      'browser.download.useDownloadDir': true,
      'browser.download.manager.showWhenStarting': false,
      'browser.helperApps.neverAsk.saveToDisk': 'video/mp4,video/webm,video/mp2t,audio/mpeg,audio/mp4,application/octet-stream',
      'network.proxy.type': 1,
      'network.proxy.http': '127.0.0.1',
      'network.proxy.http_port': proxyPort,
      'network.proxy.allow_hijacking_localhost': true,
      'network.proxy.no_proxies_on': ''
    }
  });

  const rdp = new FirefoxRdpClient(rdpPort);
  await rdp.connect(10000);
  await rdp.installAndAttachAddon(ffUnpackedDir, FIREFOX_EXT_ID);

  // Open manager.html from the background page so we can send messages via a real extension page target
  const mgrTargetPromise = rdp.waitFor(
    (m) => m.type === 'target-available-form' && String(m.target?.url || '').endsWith('/manager.html'),
    10000
  );
  await rdp.evalAsync(`
    const url = browser.runtime.getURL('manager.html');
    await browser.tabs.create({ url, active: true });
    return true;
  `);
  const mgrTarget = await mgrTargetPromise;
  const bgConsoleActor = rdp.consoleActor;
  let mgrConsoleActor = mgrTarget.target.consoleActor;
  await sleep(350);

  return {
    context,
    browserName,
    async sendRuntimeMessage(payload) {
      if (!mgrConsoleActor) await this.reopenManager();
      rdp.consoleActor = mgrConsoleActor || bgConsoleActor;
      try {
        return await rdp.evalAsync(
          `return await browser.runtime.sendMessage(arg);`,
          payload,
          15000
        );
      } finally {
        rdp.consoleActor = bgConsoleActor;
      }
    },
    async sendHostMessage(payload) {
      if (!mgrConsoleActor) await this.reopenManager();
      rdp.consoleActor = mgrConsoleActor || bgConsoleActor;
      try {
        return await rdp.evalAsync(
          `return await browser.runtime.sendMessage(Object.assign({ target: 'engine_host' }, arg));`,
          payload,
          15000
        );
      } finally {
        rdp.consoleActor = bgConsoleActor;
      }
    },
    async readQueue() {
      rdp.consoleActor = bgConsoleActor;
      try {
        return await rdp.evalAsync(`
          const idxRes = await browser.storage.local.get('job_index');
          if (Array.isArray(idxRes.job_index) && idxRes.job_index.length > 0) {
            const keys = idxRes.job_index.map((id) => 'job_' + id);
            const items = await browser.storage.local.get(keys);
            return idxRes.job_index.map((id) => items['job_' + id]).filter(Boolean);
          }
          const res = await browser.storage.session.get('dloader_queue');
          return Array.isArray(res.dloader_queue) ? res.dloader_queue : [];
        `);
      } catch {
        return [];
      }
    },
    async findDownloadPath(downloadId) {
      if (downloadId == null) return null;
      rdp.consoleActor = bgConsoleActor;
      try {
        return await rdp.evalAsync(
          `const [item] = await browser.downloads.search({ id: arg }); return item?.filename || null;`,
          downloadId
        );
      } catch {
        return null;
      }
    },
    async setOffline(offline) {
      await context.setOffline(offline);
    },
    async closeManagerWindow() {
      // Firefox engine host IS the manager tab — closing it is equivalent to killing the host.
      rdp.consoleActor = bgConsoleActor;
      await rdp.evalAsync(`
        const tabs = await browser.tabs.query({});
        for (const t of tabs) {
          if (String(t.url || '').endsWith('/manager.html')) {
            await browser.tabs.remove(t.id);
          }
        }
        return true;
      `).catch(() => {});
      mgrConsoleActor = null;
    },
    async reopenManager() {
      rdp.consoleActor = bgConsoleActor;
      const mgrTargetPromise = rdp.waitFor(
        (m) => m.type === 'target-available-form' && String(m.target?.url || '').endsWith('/manager.html'),
        10000
      );
      await rdp.evalAsync(`
        const url = browser.runtime.getURL('manager.html');
        await browser.tabs.create({ url, active: true });
        return true;
      `);
      const mgrTarget = await mgrTargetPromise;
      mgrConsoleActor = mgrTarget.target.consoleActor;
      await sleep(500);
    },
    async killEngineHost() {
      await this.closeManagerWindow();
    },
    async close() {
      rdp.close();
      await context.close().catch(() => {});
    }
  };
}

/**
 * Find the downloaded output file in `downloadDir` (ignoring `.crdownload` and `.part`).
 * @param {string} downloadDir
 * @param {string | null} [hintPath]
 * @returns {string | null}
 */
function findCompletedDownloadFile(downloadDir, hintPath = null) {
  if (hintPath && fs.existsSync(hintPath)) {
    const st = fs.statSync(hintPath);
    if (st.size > 0 && !hintPath.endsWith('.crdownload') && !hintPath.endsWith('.part')) {
      return hintPath;
    }
  }
  if (!fs.existsSync(downloadDir)) return null;
  const entries = fs.readdirSync(downloadDir)
    .filter((f) => !f.endsWith('.crdownload') && !f.endsWith('.part') && !f.startsWith('.'))
    .map((f) => {
      const full = path.join(downloadDir, f);
      const st = fs.statSync(full);
      return { full, size: st.size, mtime: st.mtimeMs };
    })
    .filter((x) => x.size > 0)
    .sort((a, b) => b.mtime - a.mtime);
  return entries[0]?.full || null;
}

/**
 * Execute one chaos scenario run end-to-end.
 * @param {{
 *   playwright: any,
 *   browserName: 'chromium' | 'firefox',
 *   fault: string,
 *   downloadType: string,
 *   sizeBytes: number,
 *   runIndex: number,
 *   ffUnpackedDir: string,
 *   faultClass?: string
 * }} params
 */
async function runSingleChaos({ playwright, browserName, fault, downloadType, sizeBytes, runIndex, ffUnpackedDir, faultClass }) {
  const tmpBase = os.tmpdir().length > 40 ? '/tmp' : os.tmpdir();
  const workRoot = fs.mkdtempSync(path.join(tmpBase, `dl-ch-${browserName[0]}-${fault}-`));
  const profileDir = path.join(workRoot, 'profile');
  const downloadDir = path.join(workRoot, 'downloads');
  const startedAt = Date.now();

  const testServer = createTestServer({ port: 0 });
  const proxy = createChaosProxy({ port: 0, blockedPorts: [47921] });

  /** @type {any} */
  let session = null;

  const result = {
    runIndex,
    browser: browserName,
    fault,
    faultClass: faultClass || classOf(fault),
    downloadType,
    fileSizeBytes: sizeBytes,
    passed: false,
    sha256Match: false,
    expectedSha256: '',
    actualSha256: '',
    actualFileSize: 0,
    bytesSentAtFault: 0,
    totalBytesDownloaded: 0,
    overheadRatio: 0,
    resumeTimeMs: null,
    finalState: 'unknown',
    errorCode: '',
    errorReason: '',
    resumable: null,
    durationMs: 0,
    notes: ''
  };

  try {
    const { baseUrl } = await testServer.start();
    const { proxyUrl, port: proxyPort } = await proxy.start();

    const filePath = `/files/chaos-${runIndex}.mp4`;
    let downloadUrl = `${baseUrl}${filePath}`;
    let protocol = 'direct';
    let ext = 'mp4';

    const needsInFlightWindow = [
      'sigkill', 'close', 'window-close', 'host-respawn',
      'offline', 'proxy-kill', 'expire', 'etag-change'
    ].includes(fault);
    const inFlightBps = Math.max(128 * 1024, Math.floor(sizeBytes / 6));
    const isDirectLike = downloadType === 'direct' || downloadType === 'direct-large';

    /** @type {string} */
    let audioUrl = '';
    /** @type {string} */
    let videoSeed = '';

    if (isDirectLike) {
      const seed = `chaos-${fault}-${runIndex}`;
      videoSeed = seed;
      if (fault === 'none' || fault === 'disk-quota') {
        testServer.setPathConfig(filePath, { mode: 'range', size: sizeBytes, seed });
      } else if (fault === 'no-range') {
        testServer.setPathConfig(filePath, { mode: 'no-range', size: sizeBytes, seed });
      } else if (fault === 'drop') {
        testServer.setPathConfig(filePath, { mode: 'drop', dropKind: 'rst', dropLimit: 1, dropAt: Math.floor(sizeBytes * 0.4), size: sizeBytes, seed });
      } else if (fault === 'stall') {
        testServer.setPathConfig(filePath, { mode: 'stall', stallLimit: 1, stallAfterBytes: Math.floor(sizeBytes * 0.3), stallMs: 8000, size: sizeBytes, seed });
      } else if (fault === 'slow') {
        testServer.setPathConfig(filePath, {
          mode: 'slow',
          bps: Math.max(64 * 1024, Math.floor(sizeBytes / 8)),
          size: sizeBytes,
          seed
        });
      } else if (fault === 'throttle') {
        testServer.setPathConfig(filePath, { mode: 'throttle', throttleStatus: 429, retryAfterSec: 1, throttleLimit: 2, size: sizeBytes, seed });
      } else if (fault === 'http-503') {
        testServer.setPathConfig(filePath, { mode: 'throttle', throttleStatus: 503, retryAfterSec: 1, throttleLimit: 2, size: sizeBytes, seed });
      } else if (fault === 'expire') {
        // TTL must outlive browser/engine startup (Firefox RDP is slower) but expire before resume.
        testServer.setPathConfig(filePath, { mode: 'expire', expireStatus: 403, size: sizeBytes, seed, bps: inFlightBps });
        const expireTtlMs = browserName === 'firefox' ? 20000 : 8000;
        const signed = testServer.signUrl(filePath, expireTtlMs);
        downloadUrl = `${baseUrl}${signed}`;
        result.notes = `expireTtlMs=${expireTtlMs}`;
      } else if (fault === 'etag-change') {
        testServer.setPathConfig(filePath, { mode: 'slow', size: sizeBytes, seed, bps: inFlightBps });
      } else if (needsInFlightWindow) {
        testServer.setPathConfig(filePath, { mode: 'slow', bps: inFlightBps, size: sizeBytes, seed });
      } else {
        testServer.setPathConfig(filePath, { mode: 'range', size: sizeBytes, seed });
      }

      result.expectedSha256 = await computeDeterministicSha256(`${seed}:v1`, sizeBytes);
    } else if (downloadType === 'split') {
      const vPath = `/files/chaos-split-v-${runIndex}.mp4`;
      const aPath = `/files/chaos-split-a-${runIndex}.m4a`;
      const vSeed = `chaos-split-v-${fault}-${runIndex}`;
      const aSeed = `chaos-split-a-${fault}-${runIndex}`;
      const audioBytes = Math.max(256 * 1024, Math.floor(sizeBytes / 4));
      const videoBytes = Math.max(512 * 1024, sizeBytes - audioBytes);
      videoSeed = vSeed;
      // `drop` must not break the initial Range/HEAD probe — apply after bytes are in flight.
      const mode = fault === 'stall' ? 'stall'
        : (fault === 'drop' || needsInFlightWindow) ? 'slow' : 'range';
      testServer.setPathConfig(vPath, {
        mode,
        size: videoBytes,
        seed: vSeed,
        ...(fault === 'stall' ? { stallLimit: 1, stallAfterBytes: Math.floor(videoBytes * 0.3), stallMs: 8000 } : {}),
        ...((fault === 'drop' || needsInFlightWindow) ? { bps: Math.max(64 * 1024, Math.floor(videoBytes / 5)) } : {})
      });
      testServer.setPathConfig(aPath, { mode: 'range', size: audioBytes, seed: aSeed });
      downloadUrl = `${baseUrl}${vPath}`;
      audioUrl = `${baseUrl}${aPath}`;
      protocol = 'split';
      ext = 'mp4';
      // Synthetic split mux falls back to video-track concat; expect video SHA.
      result.expectedSha256 = await computeDeterministicSha256(`${vSeed}:v1`, videoBytes);
      result.fileSizeBytes = videoBytes;
      result.notes = 'split:expect_video_track_fallback';
    } else if (downloadType === 'dash-template') {
      const segCount = 12;
      const segPackets = Math.max(128, Math.floor(sizeBytes / (segCount * 188)));
      const segBytes = segPackets * 188;
      const basePrefix = '/dash/template';
      const dashCfg = {
        segmentCount: segCount,
        segmentPackets: segPackets,
        seed: `chaos-dash-${fault}-${runIndex}`,
        mode: /** @type {any} */ (
          fault === 'drop' ? 'drop'
            : fault === 'stall' ? 'stall'
              : fault === 'throttle' ? 'throttle'
                : needsInFlightWindow ? 'slow' : 'range'
        ),
        ...(fault === 'drop' ? { dropLimit: 1, faultSegment: 4 } : {}),
        ...(fault === 'stall' ? { stallLimit: 1, faultSegment: 4, stallMs: 8000 } : {}),
        ...(fault === 'throttle' ? { throttleLimit: 2, retryAfterSec: 1, faultSegment: 3 } : {}),
        ...(needsInFlightWindow ? { bps: Math.max(32 * 1024, Math.floor(segBytes / 3)) } : {})
      };
      testServer.setPathConfig(basePrefix, dashCfg);
      downloadUrl = `${baseUrl}${basePrefix}/manifest.mpd`;
      protocol = 'dash';
      ext = 'mp4';

      const expResp = await fetch(`${baseUrl}${basePrefix}/expected.json`);
      const expJson = await expResp.json();
      result.expectedSha256 = expJson.sha256;
      result.fileSizeBytes = expJson.totalBytes;
    } else {
      const variant = downloadType === 'hls-aes'
        ? 'aes128'
        : downloadType === 'hls-fmp4'
          ? 'fmp4'
          : downloadType === 'hls-byterange'
            ? 'byterange'
            : 'vod';
      const segCount = 16;
      const segPackets = Math.max(128, Math.floor(sizeBytes / (segCount * 188)));
      const segBytes = segPackets * 188;
      const basePrefix = `/hls/${variant}`;
      const hlsCfg = {
        segmentCount: segCount,
        segmentPackets: segPackets,
        seed: `chaos-hls-${variant}-${fault}-${runIndex}`,
        mode: /** @type {any} */ (
          fault === 'drop' ? 'drop'
            : fault === 'stall' ? 'stall'
              : fault === 'throttle' ? 'throttle'
                : needsInFlightWindow ? 'slow' : 'range'
        ),
        ...(fault === 'drop' ? { dropLimit: 1, faultSegment: 5 } : {}),
        ...(fault === 'stall' ? { stallLimit: 1, faultSegment: 5, stallMs: 8000 } : {}),
        ...(fault === 'throttle' ? { throttleLimit: 2, retryAfterSec: 1, faultSegment: 4 } : {}),
        ...(needsInFlightWindow ? { bps: Math.max(32 * 1024, Math.floor(segBytes / 3)) } : {})
      };
      testServer.setPathConfig(basePrefix, hlsCfg);
      downloadUrl = `${baseUrl}${basePrefix}/media.m3u8`;
      protocol = 'hls';
      ext = 'mp4';

      const expResp = await fetch(`${baseUrl}${basePrefix}/expected.json`);
      const expJson = await expResp.json();
      result.expectedSha256 = expJson.sha256;
      result.fileSizeBytes = expJson.totalBytes;
    }

    session = await launchBrowserWithExtension({
      playwright,
      browserName,
      profileDir,
      downloadDir,
      ffUnpackedDir,
      proxyUrl,
      proxyPort
    });

    // Cold Chromium offscreen hosts can miss the first engine_host message before Web Locks
    // leadership + worker spawn complete. Warm the host so START_DOWNLOAD cannot hang forever.
    await session
      .sendRuntimeMessage({ action: 'STORAGE_SELF_TEST', phase: 'write', jobId: `chaos_warm_${runIndex}` })
      .catch(() => null);

    const chaosStorageEstimate = fault === 'disk-quota'
      ? { usage: 990 * 1024 * 1024, quota: 1000 * 1024 * 1024 }
      : null;
    if (chaosStorageEstimate) {
      await session.sendHostMessage({
        action: 'CHAOS_SET_STORAGE_ESTIMATE',
        estimate: chaosStorageEstimate
      }).catch(() => null);
    }

    const startResp = await session.sendRuntimeMessage({
      action: 'START_DOWNLOAD',
      media: {
        title: `chaos_${fault}_${runIndex}`,
        host: '127.0.0.1',
        sourceUrl: downloadUrl,
        protocol,
        headers: {}
      },
      format: {
        url: downloadUrl,
        audioUrl: audioUrl || undefined,
        label: '720p',
        ext,
        protocol,
        hasVideo: true,
        hasAudio: true,
        sizeBytes: result.fileSizeBytes,
        ...(chaosStorageEstimate ? { __chaosStorageEstimate: chaosStorageEstimate } : {})
      }
    });

    if (fault === 'disk-quota') {
      // Wait for worker createJob / progress error with typed quota reason.
      const quotaDeadline = Date.now() + 12000;
      /** @type {any} */
      let job = null;
      while (Date.now() < quotaDeadline) {
        const queue = await session.readQueue();
        job = queue.find((j) => j.id === startResp?.jobId) || queue[0] || null;
        if (job && (job.status === 'error' || job.state === 'failed' || job.errorCode)) break;
        if (startResp && startResp.success === false) break;
        await sleep(200);
      }
      result.finalState = job?.status || (startResp?.success === false ? 'start_failed' : 'timeout_quota');
      result.errorCode = job?.errorCode || '';
      result.errorReason = job?.error || startResp?.error || '';
      const typed = /quota_exceeded|disk_full/i.test(result.errorCode)
        || /quota_exceeded|disk_full|Insufficient storage/i.test(result.errorReason);
      result.passed = typed;
      result.notes = typed ? 'typed quota failure' : 'expected typed quota_exceeded/disk_full';
      await session.sendHostMessage({ action: 'CHAOS_SET_STORAGE_ESTIMATE', estimate: null }).catch(() => {});
      return result;
    }

    if (!startResp?.success) {
      result.finalState = 'start_failed';
      result.errorReason = startResp?.error || 'START_DOWNLOAD returned failure';
      return result;
    }

    const jobId = startResp.jobId;

    async function waitForInFlight(timeoutMs = 10000) {
      // Firefox temporary-addon + RDP startup is slower; give expire/crash faults more runway.
      const effectiveTimeout = browserName === 'firefox' ? Math.max(timeoutMs, 22000) : timeoutMs;
      const targetBytes = Math.max(256 * 1024, Math.floor(result.fileSizeBytes * 0.35));
      const deadline = Date.now() + effectiveTimeout;
      while (Date.now() < deadline) {
        const st = testServer.getStats();
        if (st.liveBytesSent >= targetBytes) {
          result.bytesSentAtFault = st.liveBytesSent;
          return true;
        }
        // Also require the chrome.storage job to show durable progress so resume has a journal.
        const queue = await session.readQueue().catch(() => []);
        const job = queue.find((j) => j.id === jobId) || queue[0];
        if (job && (job.downloadedBytes > 0 || job.totalBytes > 0) && st.liveBytesSent >= Math.min(targetBytes, 64 * 1024)) {
          result.bytesSentAtFault = st.liveBytesSent;
          return true;
        }
        await sleep(80);
      }
      result.bytesSentAtFault = testServer.getStats().liveBytesSent;
      return false;
    }

    function clearSpeedCap() {
      if (isDirectLike) {
        testServer.setPathConfig(filePath, { mode: 'range', bps: 0 });
      } else if (downloadType === 'split') {
        testServer.setPathConfig(`/files/chaos-split-v-${runIndex}.mp4`, { mode: 'range', bps: 0 });
        testServer.setPathConfig(`/files/chaos-split-a-${runIndex}.m4a`, { mode: 'range', bps: 0 });
      } else if (downloadType === 'dash-template') {
        testServer.setPathConfig('/dash/template', { mode: 'range', bps: 0 });
      } else {
        const variant = downloadType === 'hls-aes'
          ? 'aes128'
          : downloadType === 'hls-fmp4'
            ? 'fmp4'
            : downloadType === 'hls-byterange'
              ? 'byterange'
              : 'vod';
        testServer.setPathConfig(`/hls/${variant}`, { mode: 'range', bps: 0 });
      }
    }

    let faultRecoveryStart = 0;

    if (fault === 'sigkill') {
      await waitForInFlight();
      sigkillProfileProcesses(profileDir);
      session = null;
      await sleep(700);
      clearSpeedCap();
      faultRecoveryStart = Date.now();
      session = await launchBrowserWithExtension({
        playwright,
        browserName,
        profileDir,
        downloadDir,
        ffUnpackedDir,
        proxyUrl,
        proxyPort
      });
    } else if (fault === 'close') {
      await waitForInFlight();
      await session.close();
      session = null;
      await sleep(700);
      clearSpeedCap();
      faultRecoveryStart = Date.now();
      session = await launchBrowserWithExtension({
        playwright,
        browserName,
        profileDir,
        downloadDir,
        ffUnpackedDir,
        proxyUrl,
        proxyPort
      });
    } else if (fault === 'offline') {
      await waitForInFlight();
      await session.setOffline(true);
      await sleep(2200);
      clearSpeedCap();
      faultRecoveryStart = Date.now();
      await session.setOffline(false);
    } else if (fault === 'proxy-kill') {
      await waitForInFlight();
      proxy.cutNetwork();
      await sleep(1800);
      clearSpeedCap();
      faultRecoveryStart = Date.now();
      proxy.restoreNetwork();
    } else if (fault === 'expire') {
      const gotBytes = await waitForInFlight(browserName === 'firefox' ? 25000 : 12000);
      // Hold the network down long enough that the signed token is past exp on resume.
      const expireTtlMs = browserName === 'firefox' ? 20000 : 8000;
      proxy.cutNetwork();
      await sleep(gotBytes ? Math.max(2500, Math.floor(expireTtlMs * 0.35)) : expireTtlMs + 1000);
      testServer.setPathConfig(filePath, { bps: 0 });
      faultRecoveryStart = Date.now();
      proxy.restoreNetwork();
    } else if (fault === 'etag-change') {
      await waitForInFlight();
      proxy.cutNetwork();
      testServer.mutatePath(filePath, `chaos-${fault}-${runIndex}`);
      testServer.setPathConfig(filePath, { bps: 0 });
      await sleep(400);
      faultRecoveryStart = Date.now();
      proxy.restoreNetwork();
    } else if (fault === 'window-close') {
      await waitForInFlight();
      await session.closeManagerWindow();
      await sleep(1500);
      clearSpeedCap();
      faultRecoveryStart = Date.now();
      await session.reopenManager();
      await sleep(1000);
      // Warm host again after manager reopen (Firefox host lives in manager).
      await session
        .sendRuntimeMessage({ action: 'STORAGE_SELF_TEST', phase: 'write', jobId: `chaos_warm2_${runIndex}` })
        .catch(() => null);
      await session.sendRuntimeMessage({ action: 'RESUME_JOB', jobId }).catch(() => {});
    } else if (fault === 'host-respawn') {
      await waitForInFlight();
      await session.killEngineHost();
      await sleep(1200);
      clearSpeedCap();
      faultRecoveryStart = Date.now();
      await session.reopenManager().catch(() => {});
      await sleep(600);
      // Force host recreation + recovery via storage self-test / resume nudge.
      await session
        .sendRuntimeMessage({ action: 'STORAGE_SELF_TEST', phase: 'write', jobId: `chaos_warm2_${runIndex}` })
        .catch(() => null);
      await sleep(400);
      await session.sendRuntimeMessage({ action: 'RESUME_JOB', jobId }).catch(() => {});
    } else if (fault === 'drop' && downloadType === 'split') {
      await waitForInFlight();
      testServer.setPathConfig(`/files/chaos-split-v-${runIndex}.mp4`, {
        mode: 'drop',
        dropKind: 'rst',
        dropLimit: 1,
        dropAt: Math.floor(result.fileSizeBytes * 0.4),
        bps: 0
      });
      faultRecoveryStart = Date.now();
    } else if (fault === 'slow' || fault === 'http-503' || fault === 'throttle') {
      // Server-side fault already configured; just mark recovery clock when progress resumes.
      faultRecoveryStart = Date.now();
    }

    const sizeScaleMs = Math.round((result.fileSizeBytes / (25 * 1024 * 1024)) * 1000);
    const waitTimeoutMs = Math.max(
      fault === 'stall' || fault === 'slow' ? 45000 : 16000,
      sizeScaleMs + (downloadType === 'direct-large' ? 120000 : 30000)
    );
    const deadline = Date.now() + waitTimeoutMs;
    let sawPostFaultProgress = false;
    let triedResumeClick = false;
    /** @type {any} */
    let lastJob = null;

    while (Date.now() < deadline) {
      const queue = await session.readQueue();
      const job = queue.find((j) => j.id === jobId) || queue[0] || null;
      lastJob = job;

      if (!job) {
        if (fault === 'sigkill' || fault === 'close') {
          result.finalState = 'lost_after_restart';
          result.errorReason = 'Queue state lost across browser restart (chrome.storage.session cleared)';
          break;
        }
      } else {
        if (faultRecoveryStart > 0 && !sawPostFaultProgress && job.status === 'downloading') {
          sawPostFaultProgress = true;
          result.resumeTimeMs = Date.now() - faultRecoveryStart;
        }
        if (
          (job.status === 'paused' || job.status === 'error' || job.status === 'waiting_network') &&
          !triedResumeClick &&
          ['sigkill', 'close', 'window-close', 'host-respawn', 'offline', 'proxy-kill'].includes(fault)
        ) {
          triedResumeClick = true;
          await session.sendRuntimeMessage({ action: 'RESUME_JOB', jobId: job.id }).catch(() => {});
        }
        if (
          (job.status === 'needs_refresh' || job.state === 'needs_refresh' || job.errorCode === 'url_expired') &&
          !triedResumeClick &&
          fault === 'expire'
        ) {
          triedResumeClick = true;
          await session.sendRuntimeMessage({ action: 'REFRESH_JOB', jobId: job.id }).catch(() => {});
        }
        if (job.status === 'completed') {
          result.finalState = 'completed';
          break;
        }
        if (job.status === 'error' && triedResumeClick) {
          result.finalState = 'error';
          result.errorReason = job.error || 'Unknown error';
          break;
        }
        if (
          job.status === 'error' &&
          !['sigkill', 'close', 'window-close', 'host-respawn', 'offline', 'proxy-kill', 'expire'].includes(fault)
        ) {
          result.finalState = 'error';
          result.errorReason = job.error || 'Unknown error';
          break;
        }
      }

      await sleep(250);
    }

    if (result.finalState === 'unknown') {
      result.finalState = lastJob ? `timeout_${lastJob.status}` : 'timeout_no_job';
      result.errorReason = lastJob?.error || 'Timed out waiting for completion/recovery';
    }

    if (result.finalState === 'completed') {
      await sleep(300);
    }

    const hintPath = lastJob?.downloadId != null ? await session.findDownloadPath(lastJob.downloadId) : null;
    const finalFile = findCompletedDownloadFile(downloadDir, hintPath);
    if (finalFile) {
      const { sha256, size } = await hashFile(finalFile);
      result.actualSha256 = sha256;
      result.actualFileSize = size;
      result.sha256Match = sha256 === result.expectedSha256;
    }

    const serverStats = testServer.getStats();
    const totalSent = Math.max(serverStats.totalBytesSent, serverStats.liveBytesSent);
    result.totalBytesDownloaded = totalSent;
    result.overheadRatio = result.fileSizeBytes > 0
      ? Number((totalSent / result.fileSizeBytes).toFixed(3))
      : 0;

    if (lastJob) {
      result.errorCode = lastJob.errorCode || '';
      if (lastJob.resumable !== undefined) result.resumable = lastJob.resumable;
      if (lastJob.restartReason) result.notes = `restarted:${lastJob.restartReason}`;
      if (!result.errorReason && lastJob.error) result.errorReason = lastJob.error;
    }

    if (fault === 'etag-change') {
      const v2Sha = await computeDeterministicSha256(`chaos-${fault}-${runIndex}:v2`, sizeBytes);
      const visibleReason = Boolean(
        lastJob?.restartReason === 'validator_changed' ||
        lastJob?.errorCode === 'validator_changed' ||
        /validator|etag/i.test(result.errorReason || '')
      );
      if (result.actualSha256 === v2Sha) {
        result.sha256Match = true;
      }
      result.passed = (result.actualSha256 === v2Sha && visibleReason)
        || (result.finalState === 'error' && visibleReason);
      if (result.actualSha256 && result.actualSha256 !== result.expectedSha256 && result.actualSha256 !== v2Sha) {
        result.notes = 'CORRUPT MIXED FILE DETECTED';
      }
    } else if (fault === 'no-range') {
      result.passed = result.finalState === 'completed' && result.sha256Match && result.resumable !== true;
      if (result.resumable === false) {
        result.notes = 'resumable=false reported honestly';
      }
    } else {
      result.passed = result.finalState === 'completed' && result.sha256Match;
    }
  } catch (err) {
    result.finalState = 'harness_error';
    result.errorReason = err instanceof Error ? err.message : String(err);
  } finally {
    result.durationMs = Date.now() - startedAt;
    if (session) {
      await session.close().catch(() => {});
    }
    sigkillProfileProcesses(profileDir);
    await proxy.stop().catch(() => {});
    await testServer.stop().catch(() => {});
    fs.rmSync(workRoot, { recursive: true, force: true });
  }

  return result;
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const args = {
    runs: 1,
    fault: 'all',
    browser: 'all',
    type: 'direct',
    matrix: '',
    sizeMb: 6,
    largeSizeMb: 64,
    runsPerClass: 100,
    seed: 20261209,
    out: '',
    compareBaseline: 'bench/results/baseline.json'
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--runs' && argv[i + 1]) args.runs = Math.max(1, Number(argv[++i]));
    else if (a === '--fault' && argv[i + 1]) args.fault = argv[++i];
    else if (a === '--browser' && argv[i + 1]) args.browser = argv[++i];
    else if (a === '--type' && argv[i + 1]) args.type = argv[++i];
    else if (a === '--matrix' && argv[i + 1]) args.matrix = argv[++i];
    else if (a === '--size-mb' && argv[i + 1]) args.sizeMb = Math.max(1, Number(argv[++i]));
    else if (a === '--large-size-mb' && argv[i + 1]) args.largeSizeMb = Math.max(8, Number(argv[++i]));
    else if (a === '--runs-per-class' && argv[i + 1]) args.runsPerClass = Math.max(1, Number(argv[++i]));
    else if (a === '--seed' && argv[i + 1]) args.seed = Number(argv[++i]) || 20261209;
    else if (a === '--out' && argv[i + 1]) args.out = argv[++i];
    else if (a === '--compare-baseline' && argv[i + 1]) args.compareBaseline = argv[++i];
  }
  return args;
}

/**
 * @param {any[]} results
 */
function computeAggregateStats(results) {
  const completed = results.filter((r) => r.finalState === 'completed' || r.sha256Match);
  const overheads = results.map((r) => Number(r.overheadRatio) || 0).filter((n) => n > 0);
  const resumes = results.map((r) => r.resumeTimeMs).filter((n) => typeof n === 'number');
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const silentCorruption = results.filter(
    (r) => r.finalState === 'completed' && r.actualSha256 && !r.sha256Match && r.fault !== 'etag-change'
  ).length;
  const zeroRestarts = results.filter(
    (r) => r.notes && /restarted:/i.test(r.notes) && r.fault !== 'etag-change'
  ).length;
  return {
    avgOverheadRatio: Number(avg(overheads).toFixed(3)),
    maxOverheadRatio: overheads.length ? Number(Math.max(...overheads).toFixed(3)) : 0,
    avgResumeTimeMs: Math.round(avg(resumes)),
    maxResumeTimeMs: resumes.length ? Math.max(...resumes) : null,
    silentCorruption,
    unexpectedZeroRestarts: zeroRestarts,
    completedRuns: completed.length
  };
}

/**
 * @param {string} baselinePath
 * @param {any} summary
 */
function loadBaselineComparison(baselinePath, summary) {
  const full = path.isAbsolute(baselinePath) ? baselinePath : path.join(REPO_ROOT, baselinePath);
  if (!fs.existsSync(full)) return null;
  try {
    const baseline = JSON.parse(fs.readFileSync(full, 'utf8'));
    return {
      baselinePassRatePct: baseline.totals?.passRatePct ?? null,
      baselinePassed: baseline.totals?.passed ?? null,
      baselineRuns: baseline.totals?.runs ?? null,
      phasePassRatePct: summary.totals.passRatePct,
      phasePassed: summary.totals.passed,
      phaseRuns: summary.totals.runs,
      deltaPassRatePct: baseline.totals?.passRatePct != null
        ? Number((summary.totals.passRatePct - baseline.totals.passRatePct).toFixed(1))
        : null
    };
  } catch {
    return null;
  }
}

/** @param {any} summary */
function renderMarkdownSummary(summary) {
  const lines = [
    `# Chaos Benchmark Results`,
    '',
    `- **Generated:** ${summary.generatedAt}`,
    `- **Version:** \`${summary.version}\``,
    `- **Matrix:** \`${summary.matrix || 'custom'}\``,
    `- **Browsers:** ${summary.browsers.join(', ')}`,
    `- **Download Types:** \`${summary.downloadType}\` (default ${(summary.sizeBytes / (1024 * 1024)).toFixed(1)} MB)`,
    `- **Total Runs:** ${summary.totals.runs} | **Passed:** ${summary.totals.passed} (${summary.totals.passRatePct}%) | **SHA-256 Exact Match:** ${summary.totals.shaMatches}/${summary.totals.runs}`,
    `- **Avg / Max Overhead:** ${summary.stats?.avgOverheadRatio ?? '-'}x / ${summary.stats?.maxOverheadRatio ?? '-'}x`,
    `- **Avg / Max Resume:** ${summary.stats?.avgResumeTimeMs ?? '-'} ms / ${summary.stats?.maxResumeTimeMs ?? '-'} ms`,
    `- **Silent Corruption:** ${summary.stats?.silentCorruption ?? 0}`,
    ''
  ];

  if (summary.baselineComparison) {
    const b = summary.baselineComparison;
    lines.push(
      `## Baseline Comparison`,
      '',
      `| Suite | Runs | Passed | Pass Rate |`,
      `| :--- | ---: | ---: | ---: |`,
      `| Baseline (Phase 0) | ${b.baselineRuns} | ${b.baselinePassed} | ${b.baselinePassRatePct}% |`,
      `| This run | ${b.phaseRuns} | ${b.phasePassed} | ${b.phasePassRatePct}% |`,
      `| Delta | | | ${b.deltaPassRatePct != null ? `${b.deltaPassRatePct > 0 ? '+' : ''}${b.deltaPassRatePct} pp` : '-'} |`,
      ''
    );
  }

  if (summary.byFaultClass) {
    lines.push(
      `## By Fault Class`,
      '',
      `| Class | Runs | Passed | Pass Rate |`,
      `| :--- | ---: | ---: | ---: |`
    );
    for (const [cls, s] of Object.entries(summary.byFaultClass)) {
      lines.push(`| ${cls} | ${s.runs} | ${s.passed} | ${s.passRatePct}% |`);
    }
    lines.push('');
  }

  lines.push(
    '| Browser | Type | Fault | Pass | SHA-256 Match | Final State | Overhead | Resume (ms) | Error / Notes |',
    '| :--- | :--- | :--- | :---: | :---: | :--- | :---: | :---: | :--- |'
  );

  for (const r of summary.results) {
    const passIcon = r.passed ? 'PASS' : 'FAIL';
    const shaIcon = r.sha256Match ? 'YES' : (r.actualSha256 ? 'MISMATCH' : 'NO FILE');
    const resumeStr = r.resumeTimeMs != null ? String(r.resumeTimeMs) : '-';
    const reason = (r.notes ? `${r.notes}; ` : '') + (r.errorReason || '-');
    lines.push(
      `| ${r.browser} | \`${r.downloadType}\` | \`${r.fault}\` | ${passIcon} | ${shaIcon} | \`${r.finalState}\` | ${r.overheadRatio}x | ${resumeStr} | ${reason.replace(/\|/g, '/').slice(0, 90)} |`
    );
  }
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const playwright = await import('playwright');
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

  const browsers = args.browser === 'all'
    ? /** @type {Array<'chromium' | 'firefox'>} */ (['chromium', 'firefox'])
    : /** @type {Array<'chromium' | 'firefox'>} */ (args.browser.split(','));

  const faults = args.fault === 'all'
    ? (args.matrix === 'phase7' || args.matrix === 'randomized' ? [...PHASE7_FAULTS] : ALL_FAULTS)
    : args.fault.split(',');
  const types = args.type === 'all'
    ? /** @type {Array<any>} */ (['direct', 'hls', 'hls-aes', 'hls-fmp4', 'hls-byterange', 'dash-template', 'split'])
    : /** @type {Array<any>} */ (args.type.split(','));

  // Prepare unpacked Firefox extension once if Firefox is included
  let ffUnpackedDir = '';
  if (browsers.includes('firefox')) {
    const zipPath = findFirefoxZip();
    if (!zipPath) {
      throw new Error('Firefox zip not found. Run `npm run build` first.');
    }
    ffUnpackedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dloader-ff-unpacked-'));
    execFileSync('unzip', ['-q', zipPath, '-d', ffUnpackedDir]);
  }

  const sizeBytes = Math.round(args.sizeMb * 1024 * 1024);
  const results = [];

  /** @type {Array<{ browserName: 'chromium' | 'firefox', downloadType: any, fault: string, bytes: number, faultClass?: string, runIndex?: number }>} */
  const plan = [];
  if (args.matrix === 'baseline') {
    const baselineFaults = [
      'none', 'sigkill', 'close', 'offline', 'proxy-kill', 'drop', 'stall',
      'expire', 'etag-change', 'no-range', 'throttle'
    ];
    for (const browserName of browsers) {
      for (const fault of baselineFaults) {
        plan.push({ browserName, downloadType: 'direct', fault, bytes: sizeBytes });
      }
      for (const fault of ['none', 'sigkill', 'close', 'proxy-kill', 'drop', 'stall']) {
        plan.push({ browserName, downloadType: 'hls', fault, bytes: 3 * 1024 * 1024 });
      }
      for (const fault of ['none', 'sigkill', 'drop']) {
        plan.push({ browserName, downloadType: 'hls-aes', fault, bytes: 3 * 1024 * 1024 });
      }
    }
  } else if (args.matrix === 'segments') {
    for (const browserName of browsers) {
      for (const fault of ['none', 'sigkill', 'close', 'offline', 'proxy-kill', 'drop', 'stall', 'throttle']) {
        plan.push({ browserName, downloadType: 'hls', fault, bytes: 3 * 1024 * 1024 });
      }
      for (const fault of ['none', 'sigkill', 'close', 'drop']) {
        plan.push({ browserName, downloadType: 'hls-aes', fault, bytes: 3 * 1024 * 1024 });
      }
      for (const fault of ['none', 'sigkill']) {
        plan.push({ browserName, downloadType: 'hls-fmp4', fault, bytes: 3 * 1024 * 1024 });
      }
      for (const fault of ['none', 'drop']) {
        plan.push({ browserName, downloadType: 'hls-byterange', fault, bytes: 3 * 1024 * 1024 });
      }
      for (const fault of ['none', 'sigkill', 'drop', 'stall']) {
        plan.push({ browserName, downloadType: 'dash-template', fault, bytes: 3 * 1024 * 1024 });
      }
    }
  } else if (args.matrix === 'phase7') {
    plan.push(...buildPhase7Matrix({
      browsers,
      sizeMb: args.sizeMb,
      largeSizeMb: args.largeSizeMb
    }));
  } else if (args.matrix === 'randomized') {
    plan.push(...buildRandomizedPlan({
      browsers,
      sizeMb: args.sizeMb,
      largeSizeMb: args.largeSizeMb,
      runsPerClass: args.runsPerClass,
      seed: args.seed
    }));
  } else {
    for (const browserName of browsers) {
      for (const downloadType of types) {
        for (const fault of faults) {
          plan.push({
            browserName,
            downloadType,
            fault,
            bytes: bytesForType(downloadType, { sizeMb: args.sizeMb, largeSizeMb: args.largeSizeMb })
          });
        }
      }
    }
  }

  console.log(`[chaos] plan size: ${plan.length} steps; matrix=${args.matrix || 'custom'}; seed=${args.seed}`);

  try {
    for (let i = 0; i < plan.length; i++) {
      const step = plan[i];
      const repeats = args.matrix === 'randomized' || args.matrix === 'phase7' ? 1 : args.runs;
      for (let runIndex = 1; runIndex <= repeats; runIndex++) {
        const effectiveRun = step.runIndex || runIndex;
        process.stdout.write(
          `[chaos] ${step.browserName} | ${step.downloadType} | ${step.fault} (#${effectiveRun}, ${i + 1}/${plan.length}) ... `
        );
        const r = await runSingleChaos({
          playwright,
          browserName: step.browserName,
          fault: step.fault,
          downloadType: step.downloadType,
          sizeBytes: step.bytes,
          runIndex: effectiveRun,
          ffUnpackedDir,
          faultClass: step.faultClass
        });
        results.push(r);
        console.log(`${r.passed ? 'PASS' : 'FAIL'} (${r.finalState}, sha=${r.sha256Match}, overhead=${r.overheadRatio}x, ${r.durationMs}ms)`);
      }
    }
  } finally {
    if (ffUnpackedDir) fs.rmSync(ffUnpackedDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.passed).length;
  const shaMatches = results.filter((r) => r.sha256Match).length;
  const stats = computeAggregateStats(results);
  /** @type {Record<string, { runs: number, passed: number, passRatePct: number }>} */
  const byFaultClass = {};
  for (const r of results) {
    const cls = r.faultClass || classOf(r.fault);
    if (!byFaultClass[cls]) byFaultClass[cls] = { runs: 0, passed: 0, passRatePct: 0 };
    byFaultClass[cls].runs += 1;
    if (r.passed) byFaultClass[cls].passed += 1;
  }
  for (const s of Object.values(byFaultClass)) {
    s.passRatePct = s.runs > 0 ? Number(((s.passed / s.runs) * 100).toFixed(1)) : 0;
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    version: pkg.version,
    matrix: args.matrix || 'custom',
    seed: args.seed,
    browsers,
    downloadType: args.matrix === 'baseline'
      ? 'direct,hls,hls-aes'
      : args.matrix === 'segments'
        ? 'hls,hls-aes,hls-fmp4,hls-byterange,dash-template'
        : args.matrix === 'phase7' || args.matrix === 'randomized'
          ? 'direct,direct-large,hls,hls-aes,dash-template,split'
          : types.join(','),
    sizeBytes,
    largeSizeMb: args.largeSizeMb,
    totals: {
      runs: results.length,
      passed,
      failed: results.length - passed,
      passRatePct: results.length > 0 ? Number(((passed / results.length) * 100).toFixed(1)) : 0,
      shaMatches
    },
    stats,
    byFaultClass,
    baselineComparison: null,
    results
  };
  summary.baselineComparison = loadBaselineComparison(args.compareBaseline, summary);

  const outDir = path.join(REPO_ROOT, 'bench', 'results');
  fs.mkdirSync(outDir, { recursive: true });
  const baseName = args.out
    ? args.out.replace(/\.(json|md)$/i, '')
    : path.join(outDir, `chaos-${Date.now()}`);
  const resolvedBase = path.isAbsolute(baseName) ? baseName : path.join(REPO_ROOT, baseName);
  fs.mkdirSync(path.dirname(resolvedBase), { recursive: true });

  const jsonPath = `${resolvedBase}.json`;
  const mdPath = `${resolvedBase}.md`;
  fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2) + '\n');
  fs.writeFileSync(mdPath, renderMarkdownSummary(summary));

  console.log(`\nSaved JSON report -> ${jsonPath}`);
  console.log(`Saved Markdown summary -> ${mdPath}`);
  console.log(`Summary: ${passed}/${results.length} passed (${summary.totals.passRatePct}%), SHA-256 matches: ${shaMatches}/${results.length}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
