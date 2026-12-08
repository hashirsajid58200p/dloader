// @ts-check
import http from 'node:http';
import net from 'node:net';

/**
 * Local killable HTTP forward proxy for chaos testing.
 * - Supports `cutNetwork()` (abruptly resets all active sockets and refuses new ones) and `restoreNetwork()`.
 * - Blocks specified localhost ports (default `[47921]` — Dloader companion daemon) so chaos runs test the
 *   pure in-browser engine without altering host services.
 *
 * @param {{ host?: string, port?: number, blockedPorts?: number[] }} [opts]
 */
export function createChaosProxy(opts = {}) {
  const host = opts.host || '127.0.0.1';
  const requestedPort = opts.port ?? 0;
  const blockedPorts = new Set(opts.blockedPorts ?? [47921]);

  let networkCut = false;
  let forwardedBytes = 0;
  let blockedCount = 0;
  /** @type {Set<net.Socket>} */
  const activeSockets = new Set();

  /** @param {net.Socket} sock */
  function trackSocket(sock) {
    if (activeSockets.has(sock)) return;
    activeSockets.add(sock);
    sock.on('close', () => activeSockets.delete(sock));
  }

  /** @param {net.Socket} sock */
  function hardDestroy(sock) {
    try {
      if (typeof sock.resetAndDestroy === 'function') sock.resetAndDestroy();
      else sock.destroy();
    } catch {
      // ignore
    }
  }

  const server = http.createServer((clientReq, clientRes) => {
    if (clientReq.socket) trackSocket(clientReq.socket);

    if (networkCut) {
      if (clientReq.socket) hardDestroy(clientReq.socket);
      return;
    }

    let target;
    try {
      target = new URL(clientReq.url || '/', `http://${clientReq.headers.host || '127.0.0.1'}`);
    } catch {
      clientRes.writeHead(400);
      clientRes.end('Bad Request');
      return;
    }

    const targetPort = Number(target.port || (target.protocol === 'https:' ? 443 : 80));
    if (blockedPorts.has(targetPort)) {
      blockedCount++;
      clientRes.writeHead(503, { 'Content-Type': 'text/plain' });
      clientRes.end('Blocked by chaos proxy');
      return;
    }

    const headers = { ...clientReq.headers };
    delete headers['proxy-connection'];

    const upstreamReq = http.request(
      {
        hostname: target.hostname,
        port: targetPort,
        method: clientReq.method,
        path: `${target.pathname}${target.search}`,
        headers
      },
      (upstreamRes) => {
        if (upstreamRes.socket) trackSocket(upstreamRes.socket);
        clientRes.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
        upstreamRes.on('data', (chunk) => {
          forwardedBytes += chunk.length;
        });
        upstreamRes.pipe(clientRes);
      }
    );

    upstreamReq.on('socket', (sock) => trackSocket(sock));
    upstreamReq.on('error', () => {
      if (!clientRes.headersSent) {
        clientRes.writeHead(502);
        clientRes.end('Bad Gateway');
      } else {
        clientRes.destroy();
      }
    });

    clientReq.pipe(upstreamReq);
  });

  server.on('connect', (req, clientSocket, head) => {
    trackSocket(clientSocket);
    if (networkCut) {
      hardDestroy(clientSocket);
      return;
    }
    const [targetHost, rawPort] = (req.url || '').split(':');
    const targetPort = Number(rawPort || 443);
    if (blockedPorts.has(targetPort)) {
      blockedCount++;
      clientSocket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
      clientSocket.destroy();
      return;
    }
    const upstream = net.connect(targetPort, targetHost, () => {
      trackSocket(upstream);
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on('error', () => hardDestroy(clientSocket));
    clientSocket.on('error', () => hardDestroy(upstream));
  });

  return {
    server,
    cutNetwork() {
      networkCut = true;
      for (const sock of [...activeSockets]) {
        hardDestroy(sock);
      }
      activeSockets.clear();
    },
    restoreNetwork() {
      networkCut = false;
    },
    isCut: () => networkCut,
    getStats: () => ({ forwardedBytes, blockedCount, activeConnections: activeSockets.size }),
    resetStats() {
      forwardedBytes = 0;
      blockedCount = 0;
    },
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(requestedPort, host, () => resolve(undefined));
      });
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : requestedPort;
      return { host, port, proxyUrl: `http://${host}:${port}` };
    },
    async stop() {
      this.cutNetwork();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    }
  };
}
