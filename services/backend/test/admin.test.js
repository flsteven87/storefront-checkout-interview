import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startBackend } from './harness.js';

let api;
before(async () => (api = await startBackend({ frontendUrl: 'http://shop.test' })));
after(() => api.close());

const valid = (over = {}) => ({ sku: 'UNIT-MUG-01', name: 'Unit Mug', price_cents: 1800, currency: 'USD', inventory: 5, ...over });

test('POST /products stores the product in canonical form and lists it', async () => {
  const res = await api.request('POST', '/products', { body: valid({ sku: '  unit-new-01 ' }) });
  assert.equal(res.status, 201);
  assert.equal(res.json.sku, 'UNIT-NEW-01');
  assert.equal((await api.request('GET', '/products/unit-new-01')).json.name, 'Unit Mug');
});

test('POST /products answers 409 for an existing SKU in any case and 400 with the error shape for bad fields', async () => {
  assert.equal((await api.request('POST', '/products', { body: valid({ sku: 'tee-classic-blk' }) })).status, 409);
  const bad = await api.request('POST', '/products', { body: valid({ sku: 'UNIT-BAD-01', price_cents: '1200' }) });
  assert.equal(bad.status, 400);
  assert.equal(typeof bad.json.error.code, 'string');
  assert.equal(typeof bad.json.error.message, 'string');
});

test('restock adds a positive integer quantity; bad quantities and unknown SKUs leave stock alone', async () => {
  await api.request('POST', '/products', { body: valid({ sku: 'UNIT-RESTOCK', inventory: 3 }) });
  for (const quantity of [0, -1, 2.5, '4']) {
    assert.equal((await api.request('POST', '/products/UNIT-RESTOCK/restock', { body: { quantity } })).status, 400);
  }
  const ok = await api.request('POST', '/products/unit-restock/restock', { body: { quantity: 5 } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.inventory, 8);
  assert.equal((await api.request('POST', '/products/NO-SUCH/restock', { body: { quantity: 1 } })).status, 404);
});

test('CORS preflight allows the frontend origin, methods and headers', async () => {
  const res = await api.request('OPTIONS', '/orders', { headers: { origin: 'http://shop.test', 'access-control-request-method': 'POST' } });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), 'http://shop.test');
  assert.match(res.headers.get('access-control-allow-methods'), /POST/);
  assert.match(res.headers.get('access-control-allow-headers'), /Idempotency-Key/);
});
