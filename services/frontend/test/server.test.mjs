import { ServerResponse } from "node:http";
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFrontendServer } from '../server.js';

async function start(t) {
  const server = createFrontendServer({ backendUrl: 'http://api.test:4000', paymentUrl: 'http://pay.test:4242' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('every page is served as HTML that loads its config and script', async (t) => {
  const base = await start(t);
  for (const [path, script] of [['/', 'shop.js'], ['/checkout', 'checkout.js'], ['/subscribe', 'subscribe.js'], ['/admin', 'admin.js']]) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type'), /text\/html/);
    const html = await res.text();
    assert.match(html, /src="\/config\.js"/);
    assert.match(html, new RegExp(`src="/${script}"`));
  }
});

test('config.js hands the page the service URLs from the environment, and nothing secret', async (t) => {
  const base = await start(t);
  const res = await fetch(`${base}/config.js`);
  assert.match(res.headers.get('content-type'), /javascript/);
  const text = await res.text();
  assert.match(text, /"backendUrl":"http:\/\/api\.test:4000"/);
  assert.match(text, /"paymentUrl":"http:\/\/pay\.test:4242"/);
  assert.doesNotMatch(text, /sk_|whsec_/);
});

test('scripts and styles are served; anything else is a 404', async (t) => {
  const base = await start(t);
  for (const asset of ['/store.js', '/format.js', '/flows.js', '/styles.css', '/admin.js']) {
    assert.equal((await fetch(base + asset)).status, 200, asset);
  }
  for (const path of ['/nope', '/../package.json', '/%2e%2e/server.js', '/server.js']) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
});

test('a request-target parsing failure returns a client error', async () => {
  const server = createFrontendServer({});
  const req = { method: 'GET', url: { toString() { throw new TypeError('simulated invalid URL'); } } };
  const res = new ServerResponse(req);
  await server.listeners('request')[0](req, res);
  assert.equal(res.statusCode, 400);
  assert.ok(res.writableEnded);
});
