// @ts-check
import net from 'node:net';

/**
 * Minimal zero-dependency Firefox Remote Debugging Protocol (RDP) client for loading
 * temporary MV3 extensions and evaluating JS inside the extension's background context.
 */
export class FirefoxRdpClient {
  /**
   * @param {number} port
   */
  constructor(port) {
    this.port = port;
    /** @type {net.Socket | null} */
    this.sock = null;
    this.buf = Buffer.alloc(0);
    /** @type {Array<{ pred: (m: any) => boolean, resolve: (m: any) => void, reject: (e: Error) => void, timer: NodeJS.Timeout }>} */
    this.waiters = [];
    this.consoleActor = '';
    this.addonOrigin = '';
    this._evalSeq = 0;
  }

  /**
   * Connect to Firefox `-start-debugger-server <port>` with retries while Firefox boots.
   * @param {number} [timeoutMs]
   */
  async connect(timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        await new Promise((resolve, reject) => {
          const sock = net.connect(this.port, '127.0.0.1');
          sock.once('connect', () => {
            this.sock = sock;
            this._attachListeners(sock);
            resolve(undefined);
          });
          sock.once('error', (err) => {
            sock.destroy();
            reject(err);
          });
        });
        await this.waitFor((m) => m.from === 'root', 4000);
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    throw new Error(`Could not connect to Firefox RDP on port ${this.port}`);
  }

  /** @param {net.Socket} sock */
  _attachListeners(sock) {
    sock.on('data', (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      while (true) {
        const colon = this.buf.indexOf(0x3a);
        if (colon === -1) break;
        const len = Number.parseInt(this.buf.subarray(0, colon).toString('ascii'), 10);
        if (!Number.isFinite(len) || this.buf.length < colon + 1 + len) break;
        const raw = this.buf.subarray(colon + 1, colon + 1 + len).toString('utf8');
        this.buf = this.buf.subarray(colon + 1 + len);
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          continue;
        }
        const idx = this.waiters.findIndex((w) => w.pred(msg));
        if (idx !== -1) {
          const [w] = this.waiters.splice(idx, 1);
          clearTimeout(w.timer);
          w.resolve(msg);
        }
      }
    });
    sock.on('close', () => {
      for (const w of this.waiters.splice(0)) {
        clearTimeout(w.timer);
        w.reject(new Error('Firefox RDP socket closed'));
      }
    });
  }

  /**
   * @param {(m: any) => boolean} pred
   * @param {number} [ms]
   * @returns {Promise<any>}
   */
  waitFor(pred, ms = 8000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(new Error('Firefox RDP wait timeout'));
      }, ms);
      this.waiters.push({ pred, resolve, reject, timer });
    });
  }

  /** @param {Record<string, any>} obj */
  send(obj) {
    if (!this.sock || this.sock.destroyed) throw new Error('Firefox RDP not connected');
    const payload = Buffer.from(JSON.stringify(obj), 'utf8');
    this.sock.write(Buffer.concat([Buffer.from(`${payload.length}:`), payload]));
  }

  /**
   * Install temporary MV3 addon and attach to its background page console actor.
   * @param {string} unpackedAddonDir
   * @param {string} expectedAddonId
   */
  async installAndAttachAddon(unpackedAddonDir, expectedAddonId) {
    this.send({ to: 'root', type: 'getRoot' });
    const root = await this.waitFor((m) => Boolean(m.addonsActor));
    this.send({ to: root.addonsActor, type: 'installTemporaryAddon', addonPath: unpackedAddonDir });
    const inst = await this.waitFor((m) => Boolean(m.addon || m.error));
    if (inst.error) {
      throw new Error(`installTemporaryAddon failed: ${JSON.stringify(inst)}`);
    }

    this.send({ to: 'root', type: 'listAddons' });
    const { addons } = await this.waitFor((m) => Array.isArray(m.addons));
    const ext = addons.find((a) => a.id === expectedAddonId);
    if (!ext) {
      throw new Error(`Installed addon ${expectedAddonId} not found in listAddons`);
    }
    this.addonOrigin = ext.manifestURL ? new URL(ext.manifestURL).origin : '';

    this.send({ to: ext.actor, type: 'getWatcher', isServerTargetSwitchingEnabled: true });
    const watcher = await this.waitFor((m) => Boolean(m.actor || m.error));
    if (watcher.error) {
      throw new Error(`getWatcher failed: ${JSON.stringify(watcher)}`);
    }

    const bgTargetPromise = this.waitFor(
      (m) => m.type === 'target-available-form' && String(m.target?.url || '').startsWith('moz-extension://'),
      10000
    );
    this.send({ to: watcher.actor, type: 'watchTargets', targetType: 'frame' });
    const avail = await bgTargetPromise;
    this.consoleActor = avail.target.consoleActor;
    return { addonOrigin: this.addonOrigin, consoleActor: this.consoleActor };
  }

  /**
   * Evaluate a synchronous JS expression returning a JSON-serializable string in the background context.
   * @param {string} expr
   * @returns {Promise<any>}
   */
  async evalSync(expr) {
    this.send({ to: this.consoleActor, type: 'evaluateJSAsync', text: expr });
    const ev = await this.waitFor((m) => m.type === 'evaluationResult', 8000);
    if (ev.hasException) {
      throw new Error(`Firefox background eval error: ${ev.exceptionMessage || 'unknown'}`);
    }
    return ev.result;
  }

  /**
   * Evaluate an async JS body inside Firefox's extension background page and return the resolved JSON value.
   * @param {string} asyncBodyJs  JS body that returns a JSON-serializable value (may use `await` and `arg`).
   * @param {any} [arg]
   * @param {number} [timeoutMs]
   * @returns {Promise<any>}
   */
  async evalAsync(asyncBodyJs, arg = null, timeoutMs = 15000) {
    const key = `r_${++this._evalSeq}_${Date.now()}`;
    const serializedArg = JSON.stringify(arg);
    const launcher = `(() => {
      globalThis.__dloaderRdpRes = globalThis.__dloaderRdpRes || {};
      const arg = ${serializedArg};
      Promise.resolve().then(async () => {
        ${asyncBodyJs}
      }).then(
        (v) => { globalThis.__dloaderRdpRes[${JSON.stringify(key)}] = JSON.stringify({ ok: true, value: v === undefined ? null : v }); },
        (e) => { globalThis.__dloaderRdpRes[${JSON.stringify(key)}] = JSON.stringify({ ok: false, error: String(e?.message || e) }); }
      );
      return "started";
    })()`;

    await this.evalSync(launcher);

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const raw = await this.evalSync(`(() => {
        const m = globalThis.__dloaderRdpRes || {};
        const v = m[${JSON.stringify(key)}];
        if (v !== undefined) { delete m[${JSON.stringify(key)}]; return v; }
        return "";
      })()`);
      if (typeof raw === 'string' && raw.length > 0) {
        const parsed = JSON.parse(raw);
        if (!parsed.ok) throw new Error(parsed.error || 'Async eval rejected');
        return parsed.value;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error('Firefox RDP evalAsync timed out');
  }

  close() {
    if (this.sock && !this.sock.destroyed) {
      this.sock.destroy();
    }
    this.sock = null;
  }
}
