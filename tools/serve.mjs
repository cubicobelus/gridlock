// Local dev server with caching off, so edits show up on reload.
//   node tools/serve.mjs            -> http://localhost:8123/dev.html (dev page), / (built game)
//   node tools/serve.mjs 9000       -> another port
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] || 8123);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.resolve(ROOT, '.' + p);
  if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Gridlock dev page: http://localhost:${PORT}/dev.html
Built game (run npm run build first): http://localhost:${PORT}/
(close this window to stop)`);
  // --open: open the game in the default browser once the server is up (play.cmd)
  if (process.argv.includes('--open')) spawn('cmd', ['/c', 'start', '', `http://localhost:${PORT}/`], { detached: true, stdio: 'ignore' }).unref();
})
  .on('error', (e) => {
    // already running (for example a second double-click): that one serves the game
    if (e.code === 'EADDRINUSE') {
      console.log(`Already running on http://localhost:${PORT}/`);
      if (process.argv.includes('--open')) spawn('cmd', ['/c', 'start', '', `http://localhost:${PORT}/`], { detached: true, stdio: 'ignore' }).unref();
      setTimeout(() => process.exit(0), 300);
      return;
    }
    throw e;
  });
