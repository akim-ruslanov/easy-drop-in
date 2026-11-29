import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startWatchScheduler } from './watch.mjs';
import { CORS, handleApiRequest } from './router.mjs';
import { createStaticHandler } from './static.mjs';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_STATIC_DIR = fileURLToPath(new URL('../frontend/dist', import.meta.url));

function send(res, status, body) {
  if (status === 204) {
    res.writeHead(204, CORS);
    res.end();
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json', ...CORS });
  res.end(JSON.stringify(body));
}

function readJsonBody(req) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return Promise.resolve({});
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let oversized = false;
    req.on('data', (chunk) => {
      if (oversized) return;
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) {
        oversized = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (oversized) {
        const err = new Error('Request body too large');
        err.status = 413;
        return reject(err);
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

export function createAppServer({ staticDir = process.env.STATIC_DIR || DEFAULT_STATIC_DIR } = {}) {
  const serveStatic = createStaticHandler(staticDir);

  return createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');

    let body;
    try {
      body = await readJsonBody(req);
    } catch (e) {
      return send(res, e.status || 400, { error: e.message || 'Invalid request body' });
    }

    const apiRes = await handleApiRequest({
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      body,
      watchContext: { localScheduler: !process.env.SCHEDULER_ROLE_ARN },
      allowDevRoutes: process.env.NODE_ENV !== 'production',
    });

    if (apiRes) return send(res, apiRes.status, apiRes.body);

    if (serveStatic) {
      try {
        if (await serveStatic(req, res, url.pathname)) return;
      } catch (e) {
        console.error('static serve error', e);
        return send(res, 500, { error: 'Could not serve static asset' });
      }
    }

    send(res, 404, { error: 'Not found' });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createAppServer();
  const stopScheduler = startWatchScheduler();

  server.listen(PORT, HOST, () => {
    console.log(`Easy Drop-In listening on http://${HOST}:${PORT}`);
  });

  const shutdown = (signal) => {
    console.log(`Received ${signal}, shutting down…`);
    stopScheduler();
    server.closeIdleConnections();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
