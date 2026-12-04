'use strict';

/**
 * Servidor estático mínimo (sin dependencias) que sirve la carpeta web/
 * para las pruebas E2E de Playwright.  Uso: node tests/e2e/static-server.js
 * Variables: PORT (4173 por defecto), HOST (127.0.0.1 por defecto).
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

// E2E_ROOT permite apuntar a otra carpeta web/ (p. ej. otro worktree) para comparar ramas.
const ROOT = path.resolve(process.env.E2E_ROOT || path.join(__dirname, '..', '..', 'web'));
const PORT = Number(process.env.PORT) || 4173;
const HOST = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

function resolveFile(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch (_) {
    return null;
  }
  const target = path.normalize(path.join(ROOT, decoded));
  if (target !== ROOT && !target.startsWith(ROOT + path.sep)) return null;
  return target;
}

function send(res, status, body, headers) {
  res.writeHead(status, headers || { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  let file = resolveFile(pathname);
  if (!file) return send(res, 403, 'Forbidden');

  fs.stat(file, (err, stat) => {
    if (!err && stat.isDirectory()) {
      if (!pathname.endsWith('/')) {
        res.writeHead(301, { Location: pathname + '/' });
        return res.end();
      }
      file = path.join(file, 'index.html');
    } else if (err && !path.extname(file)) {
      // cleanUrls estilo Vercel: /app -> /app.html
      file = file + '.html';
    }

    fs.readFile(file, (readErr, data) => {
      if (readErr) return send(res, 404, 'Not found');
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      send(res, 200, data, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    });
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Servidor estático E2E sirviendo ${ROOT} en http://${HOST}:${PORT}/`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
