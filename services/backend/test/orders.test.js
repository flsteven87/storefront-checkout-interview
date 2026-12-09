import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startBackend, fakeGateway } from './harness.js';

let api;
let seq = 0;
before(async () => (api = await startBackend()));
after(() => api.close());

async function product(over = {}) {
  seq += 1;
  const body = { sku: `ORD-UNIT-${seq}`, name: 'Order Unit', price_cents: 1500, currency: 'USD', inventory: 10, ...over };
  const res = await api.request('POST', '/products', { body });
  assert.equal(res.status, 201);
  return res.json;
}
const order = (items, email = 'buyer@example.com') => api.request('POST', '/orders', { body: { customer_email: email, items } });

test('the server prices the order and ignores client prices', async () => {
  const p = await product({ price_cents: 1500 });
  const res = await order([{ sku: p.sku, quantity: 3, unit_price_cents: 1, price_cents: 1 }]);
  assert.equal(res.status, 201);
  assert.equal(res.json.status, 'pending_payment');
  assert.equal(res.json.amount_cents, 4500);
  assert.deepEqual(res.json.items, [{ sku: p.sku, quantity: 3, unit_price_cents: 1500 }]);
  assert.equal((await api.request('GET', `/products/${p.sku}`)).json.inventory, 10, 'creating an order keeps inventory');
});

test('the payment is created with the order id as metadata and an idempotency key derived from it, and stored before responding', async () => {
  const p = await product();
  const res = await order([{ sku: p.sku, quantity: 1 }]);
  const call = api.gateway.calls.at(-1);
  assert.deepEqual(call.request.metadata, { order_id: res.json.order_id });
  assert.equal(call.request.amount_cents, 1500);
  assert.equal(call.request.currency, 'USD');
  assert.ok(call.idempotencyKey.includes(res.json.order_id));
  assert.equal(typeof res.json.payment.client_secret, 'string');
  const stored = await api.request('GET', `/orders/${res.json.order_id}`);
  assert.equal(stored.status, 200);
  assert.equal(stored.json.payment.id, res.json.payment.id);
  assert.equal(stored.json.amount_cents, 1500);
});

test('lines for the same SKU in any case are added up before the stock check', async () => {
  const p = await product({ inventory: 3 });
  const res = await order([{ sku: p.sku, quantity: 2 }, { sku: p.sku.toLowerCase(), quantity: 2 }]);
  assert.equal(res.status, 409);
  const ok = await order([{ sku: p.sku, quantity: 1 }, { sku: ` ${p.sku.toLowerCase()}`, quantity: 2 }]);
  assert.equal(ok.status, 201);
  assert.deepEqual(ok.json.items, [{ sku: p.sku, quantity: 3, unit_price_cents: 1500 }]);
});

test('archived and unknown SKUs are 404; bad requests are 400', async () => {
  assert.equal((await order([{ sku: 'MUG-TRAVEL-12', quantity: 1 }])).status, 404);
  assert.equal((await order([{ sku: 'NO-SUCH-SKU', quantity: 1 }])).status, 404);
  const p = await product();
  for (const [email, items] of [
    ['not-an-email', [{ sku: p.sku, quantity: 1 }]],
    ['a@example.com', []],
    ['a@example.com', [{ sku: p.sku, quantity: 0 }]],
    ['a@example.com', [{ sku: p.sku, quantity: 1.5 }]],
    ['a@example.com', [{ sku: p.sku, quantity: '1' }]],
  ]) {
    assert.equal((await order(items, email)).status, 400, JSON.stringify({ email, items }));
  }
  assert.equal((await api.request('GET', '/orders/ord_does_not_exist')).status, 404);
});

test('an open order reserves its units: the last unit cannot be ordered twice', async () => {
  const p = await product({ inventory: 1 });
  assert.equal((await order([{ sku: p.sku, quantity: 1 }])).status, 201);
  assert.equal((await order([{ sku: p.sku, quantity: 1 }])).status, 409);
});

test('two concurrent orders for the last unit: exactly one is accepted', async () => {
  const p = await product({ inventory: 1 });
  const results = await Promise.all([order([{ sku: p.sku, quantity: 1 }]), order([{ sku: p.sku, quantity: 1 }])]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
});

test('when the payment service fails, the order is refused with 502 and its units are released', async () => {
  const gateway = fakeGateway();
  const createPayment = gateway.createPayment;
  let down = true;
  gateway.createPayment = (...args) => (down ? Promise.reject(new Error('connect ECONNREFUSED')) : createPayment(...args));
  const flaky = await startBackend({ gateway });
  try {
    await flaky.request('POST', '/products', { body: { sku: 'DOWN-1', name: 'x', price_cents: 100, currency: 'USD', inventory: 1 } });
    const place = () => flaky.request('POST', '/orders', { body: { customer_email: 'a@example.com', items: [{ sku: 'DOWN-1', quantity: 1 }] } });
    assert.equal((await place()).status, 502);
    down = false;
    assert.equal((await place()).status, 201, 'the failed attempt must not keep the last unit reserved');
  } finally {
    await flaky.close();
  }
});
