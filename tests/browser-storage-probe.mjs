// @ts-check
// Real cross-browser OPFS SyncAccessHandle + IndexedDB strict journal proof across Chromium & Firefox,
// including a full browser shutdown and relaunch on the same persistent profile.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { FirefoxRdpClient } from '../tools/chaos/firefox-rdp.mjs';

const REPO_ROOT = path.resolve(new URL('../', import.meta.url).pathname);
const FIREFOX_EXT_ID = 'dloader@local.extension';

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

async function runChromiumProbe(playwright) {
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dloader-p2-chrome-'));
  const profileDir = path.join(workRoot, 'profile');
  const extDir = path.join(REPO_ROOT, 'dist', 'chrome');

  async function launch() {
    const context = await playwright.chromium.launchPersistentContext(profileDir, {
      headless: false,
      args: [
        '--headless=new',
        `--disable-extensions-except=${extDir}`,
        `--load-extension=${extDir}`,
        '--no-first-run',
        '--no-default-browser-check'
      ]
    });
    let sw = context.serviceWorkers()[0];
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    const extId = new URL(sw.url()).hostname;
    const page = context.pages()[0] || await context.newPage();
    await page.goto(`chrome-extension://${extId}/manager.html`, { waitUntil: 'domcontentloaded', timeout: 15000 });
    return {
      async send(msg) {
        return await page.evaluate(
          (payload) => new Promise((resolve) => chrome.runtime.sendMessage(payload, (r) => resolve(r))),
          msg
        );
      },
      async close() {
        await context.close();
      }
    };
  }

  try {
    const s1 = await launch();
    const writeRes = await s1.send({ action: 'STORAGE_SELF_TEST', phase: 'write', jobId: 'p2_chrome' });
    assert.equal(writeRes?.ok, true, `Chromium write phase failed: ${JSON.stringify(writeRes)}`);
    await s1.close();

    // Relaunch same profile and verify OPFS + IDB survived restart
    const s2 = await launch();
    const verifyRes = await s2.send({ action: 'STORAGE_SELF_TEST', phase: 'verify', jobId: 'p2_chrome' });
    assert.equal(verifyRes?.ok, true, `Chromium post-restart verify failed: ${JSON.stringify(verifyRes)}`);
    assert.equal(verifyRes.stagedFileSize, 131072);
    await s2.send({ action: 'STORAGE_SELF_TEST', phase: 'cleanup', jobId: 'p2_chrome' });
    await s2.close();
    return { browser: 'chromium', writeRes, verifyRes };
  } finally {
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
}

async function runFirefoxProbe(playwright) {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const zipPath = path.join(REPO_ROOT, 'dist', `dloader-${pkg.version}-firefox.zip`);
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dloader-p2-ff-'));
  const profileDir = path.join(workRoot, 'profile');
  const unpackedDir = path.join(workRoot, 'ext');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(unpackedDir, { recursive: true });
  execFileSync('unzip', ['-q', zipPath, '-d', unpackedDir]);

  async function launch() {
    const rdpPort = await getFreePort();
    const context = await playwright.firefox.launchPersistentContext(profileDir, {
      headless: true,
      args: ['-start-debugger-server', String(rdpPort)],
      firefoxUserPrefs: {
        'devtools.debugger.remote-enabled': true,
        'devtools.debugger.prompt-connection': false,
        'devtools.chrome.enabled': true,
        'xpinstall.signatures.required': false
      }
    });
    const rdp = new FirefoxRdpClient(rdpPort);
    await rdp.connect(10000);
    await rdp.installAndAttachAddon(unpackedDir, FIREFOX_EXT_ID);
    const mgrPromise = rdp.waitFor(
      (m) => m.type === 'target-available-form' && String(m.target?.url || '').endsWith('/manager.html'),
      10000
    );
    await rdp.evalAsync(`await browser.tabs.create({ url: browser.runtime.getURL('manager.html'), active: true }); return true;`);
    const mgrTarget = await mgrPromise;
    await new Promise((r) => setTimeout(r, 350));
    const mgrActor = mgrTarget.target.consoleActor;
    return {
      async send(msg) {
        rdp.consoleActor = mgrActor;
        return await rdp.evalAsync(`return await browser.runtime.sendMessage(arg);`, msg, 15000);
      },
      async close() {
        rdp.close();
        await context.close();
      }
    };
  }

  try {
    const s1 = await launch();
    const writeRes = await s1.send({ action: 'STORAGE_SELF_TEST', phase: 'write', jobId: 'p2_ff' });
    assert.equal(writeRes?.ok, true, `Firefox write phase failed: ${JSON.stringify(writeRes)}`);
    await s1.close();

    // Relaunch same profile and verify OPFS + IDB survived restart
    const s2 = await launch();
    const verifyRes = await s2.send({ action: 'STORAGE_SELF_TEST', phase: 'verify', jobId: 'p2_ff' });
    assert.equal(verifyRes?.ok, true, `Firefox post-restart verify failed: ${JSON.stringify(verifyRes)}`);
    assert.equal(verifyRes.stagedFileSize, 131072);
    await s2.send({ action: 'STORAGE_SELF_TEST', phase: 'cleanup', jobId: 'p2_ff' });
    await s2.close();
    return { browser: 'firefox', writeRes, verifyRes };
  } finally {
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
}

async function main() {
  const playwright = await import('playwright');
  const chromeRes = await runChromiumProbe(playwright);
  console.log('CHROMIUM OPFS+IDB RESTART PROBE PASSED:', JSON.stringify({
    persist: chromeRes.writeRes.persistRes,
    stagedFileSize: chromeRes.verifyRes.stagedFileSize,
    tailOk: chromeRes.verifyRes.tailRange.ok,
    rangeOk: chromeRes.verifyRes.allRange.ok,
    segsOk: chromeRes.verifyRes.allSegs.ok
  }));

  const ffRes = await runFirefoxProbe(playwright);
  console.log('FIREFOX  OPFS+IDB RESTART PROBE PASSED:', JSON.stringify({
    persist: ffRes.writeRes.persistRes,
    stagedFileSize: ffRes.verifyRes.stagedFileSize,
    tailOk: ffRes.verifyRes.tailRange.ok,
    rangeOk: ffRes.verifyRes.allRange.ok,
    segsOk: ffRes.verifyRes.allSegs.ok
  }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
