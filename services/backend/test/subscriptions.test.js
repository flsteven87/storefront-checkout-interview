import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { startBackend, sign } from './harness.js';

let api;
before(async () => (api = await startBackend()));
after(() => api.close());

const email = () => `member-${randomBytes(4).toString('hex')}@example.com`;
const subscribe = (customer_email, plan_id = 'basic-monthly') => api.request('POST', '/subscriptions', { body: { customer_email, plan_id } });
const statusOf = async (e) => (await api.request('GET', `/customers/${encodeURIComponent(e)}/subscription`)).json;
let clock = Math.floor(Date.now() / 1000);
function deliver(sub, type, over = {}) {
  clock += 1;
  const evt = {
    id: `evt_${randomBytes(6).toString('hex')}`,
    type,
    created: clock,
    data: { payment_id: sub.payment.id, status: type.slice(8), amount_cents: sub.amount_cents, currency: 'USD', failure_reason: null, metadata: { subscription_id: sub.subscription_id } },
    ...over,
  };
  evt.data = { ...evt.data, ...(over.data ?? {}) };
  const raw = JSON.stringify(evt);
  return api.request('POST', '/webhooks/payments', { raw, headers: { 'x-payment-signature': sign(raw) } }).then((r) => {
    assert.equal(r.status, 200);
    return evt;
  });
}

test('a customer with no subscription reports none', async () => {
  assert.deepEqual(await statusOf('Nobody@Example.com'), { customer_email: 'nobody@example.com', status: 'none', plan_id: null });
});

test('subscribing creates a pending subscription priced by the server with the subscription id as payment metadata', async () => {
  const e = email();
  const res = await subscribe(e.toUpperCase());
  assert.equal(res.status, 201);
  assert.equal(res.json.status, 'pending');
  assert.equal(res.json.customer_email, e);
  assert.equal(res.json.amount_cents, 900);
  assert.equal(typeof res.json.payment.client_secret, 'string');
  const call = api.gateway.calls.at(-1);
  assert.deepEqual(call.request.metadata, { subscription_id: res.json.subscription_id });
  assert.ok(call.idempotencyKey.includes(res.json.subscription_id));
  assert.deepEqual(await statusOf(e), { customer_email: e, status: 'pending', plan_id: 'basic-monthly' });
});

test('a matching payment activates; an active customer cannot subscribe again', async () => {
  const e = email();
  const sub = (await subscribe(e, 'pro-annual')).json;
  assert.equal(sub.amount_cents, 19000);
  await deliver(sub, 'payment.succeeded');
  assert.equal((await statusOf(e)).status, 'active');
  assert.equal((await subscribe(e)).status, 409);
});

test('a declined payment leaves payment_failed, and the customer may try again', async () => {
  const e = email();
  const first = (await subscribe(e)).json;
  await deliver(first, 'payment.failed');
  assert.equal((await statusOf(e)).status, 'payment_failed');
  const second = await subscribe(e, 'pro-monthly');
  assert.equal(second.status, 201);
  assert.deepEqual(await statusOf(e), { customer_email: e, status: 'pending', plan_id: 'pro-monthly' }, 'GET reports the most recent subscription');
});

test('an amount or currency mismatch does not activate', async () => {
  const e = email();
  const sub = (await subscribe(e)).json;
  await deliver(sub, 'payment.succeeded', { data: { amount_cents: 100 } });
  await deliver(sub, 'payment.succeeded', { data: { currency: 'EUR' } });
  assert.equal((await statusOf(e)).status, 'pending');
});

test("Farah's case: a refund created later but delivered first still ends canceled", async () => {
  const e = email();
  const sub = (await subscribe(e)).json;
  const successCreated = clock + 1;
  const refundCreated = clock + 100;
  await deliver(sub, 'payment.refunded', { created: refundCreated });
  await deliver(sub, 'payment.succeeded', { created: successCreated });
  assert.equal((await statusOf(e)).status, 'canceled');
});

test('a later-created failed delivered before an earlier-created succeeded still ends active', async () => {
  const e = email();
  const sub = (await subscribe(e)).json;
  const successCreated = clock + 1;
  await deliver(sub, 'payment.failed', { created: clock + 50 });
  await deliver(sub, 'payment.succeeded', { created: successCreated });
  assert.equal((await statusOf(e)).status, 'active');
});

test("a late event of an older subscription does not change the newer one", async () => {
  const e = email();
  const old = (await subscribe(e)).json;
  await deliver(old, 'payment.failed');
  const current = (await subscribe(e)).json;
  await deliver(current, 'payment.succeeded');
  await deliver(old, 'payment.refunded');
  assert.equal((await statusOf(e)).status, 'active');
});

test('unknown or inactive plans are 404 and bad requests 400', async () => {
  assert.equal((await subscribe(email(), 'no-such-plan')).status, 404);
  assert.equal((await subscribe(email(), 'starter-2024')).status, 404);
  assert.equal((await subscribe('nope', 'basic-monthly')).status, 400);
  assert.equal((await api.request('POST', '/subscriptions', { body: { customer_email: email() } })).status, 400);
});
