import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const PUBLIC_DIR = fileURLToPath(new URL('./public/', import.meta.url));

// Every path the server answers. Anything else is a 404, so no request can reach outside public/.
const PAGES = {
  '/': 'shop.html',
  '/checkout': 'checkout.html',
  '/subscribe': 'subscribe.html',
  '/admin': 'admin.html',
};
const ASSETS = ['styles.css', 'store.js', 'format.js', 'flows.js', 'shop.js', 'checkout.js', 'subscribe.js', 'admin.js'];
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

export function createFrontendServer({ backendUrl, paymentUrl }) {
  // The browser calls both services directly; the URLs come from the server's environment (SPEC 1).
  // Only public URLs go to the page: no API key or webhook secret ever leaves the server.
  const configJs = `window.STORE_CONFIG = ${JSON.stringify({ backendUrl, paymentUrl })};\n`;

  return createServer(async (req, res) => {
    let pathname;
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('Invalid request URL');
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    if (pathname === '/config.js') {
      res.writeHead(200, { 'content-type': TYPES['.js'], 'cache-control': 'no-store' }).end(configJs);
      return;
    }
    const file = PAGES[pathname] ?? (ASSETS.includes(pathname.slice(1)) ? pathname.slice(1) : null);
    if (!file) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    try {
      const body = await readFile(join(PUBLIC_DIR, file));
      res.writeHead(200, { 'content-type': TYPES[file.slice(file.lastIndexOf('.'))], 'cache-control': 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end('Could not read the page');
    }
  });
}
