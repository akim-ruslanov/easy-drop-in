import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

async function isFile(filePath) {
  try {
    return (await stat(filePath)).isFile();
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return false;
    throw e;
  }
}

export function createStaticHandler(staticDir) {
  if (!staticDir) return null;
  const root = path.resolve(staticDir);
  const indexFile = path.join(root, 'index.html');

  return async function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;

    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return false;
    }

    const relPath = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
    const candidate = path.resolve(root, relPath);
    if (candidate !== root && !candidate.startsWith(root + path.sep)) return false;

    let filePath = (await isFile(candidate)) ? candidate : null;
    if (!filePath && path.extname(path.basename(relPath)) === '' && (await isFile(indexFile))) {
      filePath = indexFile;
    }
    if (!filePath) return false;

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const cacheControl =
      decoded.startsWith('/assets/') && ext !== '.html'
        ? 'public, max-age=31536000, immutable'
        : 'no-cache';

    const body = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      'Content-Length': body.length,
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  };
}
