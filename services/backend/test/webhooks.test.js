import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { startBackend, sign } from './harness.js';

let api;
let seq = 0;
before(async () => (api = await startBackend()));
after(() => api.close());

const nowSec = () => Math.floor(Date.now() / 1000);
function event({ type = 'payment.succeeded', payment_id, amount_cents, currency = 'USD', created = nowSec(), id, metadata = {} }) {
  return {
    id: id ?? `evt_${randomBytes(6).toString('hex')}`,
    type,
    created,
    data: { payment_id, status: type.replace('payment.', ''), amount_cents, currency, failure_reason: type === 'payment.failed' ? 'card_declined' : null, metadata },
  };
}
const deliver = (evt, opts) => {
  const raw = typeof evt === 'string' ? evt : JSON.stringify(evt);
  return api.request('POST', '/webhooks/payments', { raw, headers: { 'x-payment-signature': sign(raw, opts) } });
};
const unknownEvent = () => event({ payment_id: 'pay_never_seen', amount_cents: 100 });

async function pendingOrder({ inventory = 10, quantity = 2, price_cents = 1000 } = {}) {
  seq += 1;
  const sku = `HOOK-UNIT-${seq}`;
  await api.request('POST', '/products', { body: { sku, name: 'Hook', price_cents, currency: 'USD', inventory } });
  const res = await api.request('POST', '/orders', { body: { customer_email: 'hook@example.com', items: [{ sku, quantity }] } });
  assert.equal(res.status, 201);
  return { sku, order: res.json };
}
const orderStatus = async (order) => (await api.request('GET', `/orders/${order.order_id}`)).json.status;
const inventory = async (sku) => (await api.request('GET', `/products/${sku}`)).json.inventory;
const paid = (order, over = {}) =>
  event({ payment_id: order.payment.id, amount_cents: order.amount_cents, metadata: { order_id: order.order_id }, ...over });

test('a missing, malformed or wrongly signed header is rejected with 4xx', async () => {
  const raw = JSON.stringify(unknownEvent());
  const post = (headers) => api.request('POST', '/webhooks/payments', { raw, headers });
  assert.equal((await post({})).status, 401);
  for (const header of ['garbage', 't=123', `t=abc,v1=${'0'.repeat(64)}`, `t=${nowSec()},v1=zz`, `t=${nowSec()},v1=${'0'.repeat(64)}`]) {
    assert.equal((await post({ 'x-payment-signature': header })).status, 401, header);
  }
  assert.equal((await deliver(raw, { secret: 'whsec_wrong' })).status, 401);
});

test('a body changed after signing is rejected', async () => {
  const evt = unknownEvent();
  const signed = JSON.stringify(evt);
  const tampered = JSON.stringify({ ...evt, data: { ...evt.data, amount_cents: 1 } });
  const res = await api.request('POST', '/webhooks/payments', { raw: tampered, headers: { 'x-payment-signature': sign(signed) } });
  assert.equal(res.status, 401);
});

test('a timestamp more than 300 s in the past or future is rejected; within 300 s is accepted', async () => {
  const raw = JSON.stringify(unknownEvent());
  assert.equal((await deliver(raw, { t: nowSec() - 301 })).status, 401);
  assert.equal((await deliver(raw, { t: nowSec() + 301 })).status, 401);
  assert.equal((await deliver(raw, { t: nowSec() - 290 })).status, 200);
});

test('the signature covers the exact bytes: a pretty-printed body is accepted', async () => {
  const raw = JSON.stringify(unknownEvent(), null, 2) + '\n';
  assert.equal((await deliver(raw)).status, 200);
});

test('validly signed events for unknown types or payments get 2xx', async () => {
  assert.equal((await deliver(unknownEvent())).status, 200);
  assert.equal((await deliver({ ...unknownEvent(), type: 'payment.disputed' })).status, 200);
});

test('a matching payment.succeeded pays the order and turns its reservation into an inventory decrease', async () => {
  const { sku, order } = await pendingOrder({ inventory: 10, quantity: 2 });
  assert.equal((await deliver(paid(order))).status, 200);
  assert.equal(await orderStatus(order), 'paid');
  assert.equal(await inventory(sku), 8);
  const rest = await api.request('POST', '/orders', { body: { customer_email: 'x@example.com', items: [{ sku, quantity: 8 }] } });
  assert.equal(rest.status, 201, 'the paid units are no longer double-counted as reserved');
});

test('the same event delivered twice, even concurrently, takes stock once', async () => {
  const { sku, order } = await pendingOrder({ inventory: 10, quantity: 2 });
  const evt = paid(order);
  const results = await Promise.all([deliver(evt), deliver(evt)]);
  assert.deepEqual(results.map((r) => r.status), [200, 200]);
  await deliver(evt);
  assert.equal(await inventory(sku), 8);
});

test('payment.failed marks the order payment_failed and releases its units', async () => {
  const { sku, order } = await pendingOrder({ inventory: 1, quantity: 1 });
  await deliver(paid(order, { type: 'payment.failed' }));
  assert.equal(await orderStatus(order), 'payment_failed');
  assert.equal(await inventory(sku), 1);
  const next = await api.request('POST', '/orders', { body: { customer_email: 'x@example.com', items: [{ sku, quantity: 1 }] } });
  assert.equal(next.status, 201);
});

test('paid and payment_failed are terminal (D10)', async () => {
  const a = await pendingOrder({ inventory: 5, quantity: 1 });
  await deliver(paid(a.order));
  await deliver(paid(a.order, { type: 'payment.failed' }));
  assert.equal(await orderStatus(a.order), 'paid');
  assert.equal(await inventory(a.sku), 4);
  const b = await pendingOrder({ inventory: 5, quantity: 1 });
  await deliver(paid(b.order, { type: 'payment.failed' }));
  await deliver(paid(b.order));
  assert.equal(await orderStatus(b.order), 'payment_failed');
  assert.equal(await inventory(b.sku), 5);
});

test('an amount or currency mismatch does not pay the order', async () => {
  const { sku, order } = await pendingOrder({ inventory: 5, quantity: 1, price_cents: 1000 });
  assert.equal((await deliver(paid(order, { amount_cents: 1 }))).status, 200);
  assert.equal((await deliver(paid(order, { currency: 'EUR' }))).status, 200);
  assert.equal(await orderStatus(order), 'pending_payment');
  assert.equal(await inventory(sku), 5);
});

test('an unknown payment_id changes nothing even when its metadata names a known order', async () => {
  const { sku, order } = await pendingOrder({ inventory: 5, quantity: 1 });
  const res = await deliver(paid(order, { payment_id: 'pay_someone_else' }));
  assert.equal(res.status, 200);
  assert.equal(await orderStatus(order), 'pending_payment');
  assert.equal(await inventory(sku), 5);
});
