import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startBackend } from './harness.js';

let api;
let first;
before(async () => {
  api = await startBackend({ legacySecret: 'whsec_legacy_pinecone_2025' });
  first = await api.request('POST', '/admin/migrations/legacy');
});
after(() => api.close());

const statusOf = async (email) => {
  const { status, plan_id } = (await api.request('GET', `/customers/${encodeURIComponent(email)}/subscription`)).json;
  return { status, plan_id };
};

// Inventory section 4.2, branch A (pro-annual 19000, team-monthly 4900), D9 `none` for hana, isaac and jules.
const EXPECTED = {
  'avery.chen@example.com': ['active', 'pro-monthly'],
  'blake.morgan@example.com': ['active', 'basic-monthly'],
  'carmen.diaz@example.com': ['active', 'pro-annual'],
  'devon.price@example.com': ['active', 'basic-monthly'],
  'emery.walsh@example.com': ['active', 'pro-monthly'],
  'farah.haddad@example.com': ['canceled', 'pro-monthly'],
  'priya.shah@example.com': ['active', 'pro-monthly'],
  'gabriel.okafor@example.com': ['payment_failed', 'pro-monthly'],
  'hana.suzuki@example.com': ['none', null],
  'isaac.berg@example.com': ['none', null],
  'jules.martin@example.com': ['none', null],
  'kai.nakamura@example.com': ['active', 'pro-monthly'],
  'lena.fischer@example.com': ['active', 'basic-monthly'],
  'milo.rossi@example.com': ['canceled', 'pro-monthly'],
  'nora.quinn@example.com': ['active', 'basic-monthly'],
  'rae.kim@example.com': ['none', null],
  'quinn.adams@example.com': ['active', 'team-monthly'],
  'unknown.buyer@example.net': ['none', null],
};

async function snapshot() {
  const out = {};
  for (const email of Object.keys(EXPECTED)) out[email] = await statusOf(email);
  return out;
}

test('customers: 19 read, 17 imported, 2 rejected (duplicate Priya on line 8, invalid email on line 17)', () => {
  assert.equal(first.status, 200);
  const c = first.json.customers;
  assert.equal(c.rows_read, 19);
  assert.equal(c.imported, 17);
  assert.deepEqual(c.rejected.map((r) => r.line), [8, 17]);
  assert.match(c.rejected[0].reason, /cust_019/);
  assert.match(c.rejected[1].reason, /email/);
});

test('deliveries: 24 read, 17 applied, 7 skipped, each with its reason', () => {
  const e = first.json.events;
  assert.equal(e.deliveries_read, 24);
  assert.equal(e.applied, 17);
  const reasons = Object.fromEntries(e.skipped.map((s) => [s.delivery_id, s.reason]));
  assert.deepEqual(Object.keys(reasons).sort(), ['dlv_0008', 'dlv_0012', 'dlv_0013', 'dlv_0014', 'dlv_0020', 'dlv_0021', 'dlv_0024']);
  assert.match(reasons.dlv_0008, /duplicate.*dlv_0007/i);
  assert.match(reasons.dlv_0024, /duplicate.*dlv_0004/i);
  assert.match(reasons.dlv_0012, /signature/i);
  assert.match(reasons.dlv_0021, /signature/i);
  assert.match(reasons.dlv_0013, /amount/i);
  assert.match(reasons.dlv_0014, /currency/i);
  assert.match(reasons.dlv_0020, /unknown customer/i);
});

test('every migrated customer ends with the status and plan their signed, matching events support', async () => {
  const state = await snapshot();
  for (const [email, [status, plan_id]] of Object.entries(EXPECTED)) {
    assert.deepEqual(state[email], { status, plan_id }, email);
  }
});

test('customers whose old-store status the payments do not support are listed for review', () => {
  const emails = first.json.customers.needs_review.map((r) => r.email).sort();
  assert.deepEqual(emails, ['farah.haddad@example.com', 'hana.suzuki@example.com', 'isaac.berg@example.com', 'jules.martin@example.com']);
});

test('a second run returns the same report and leaves the same state', async () => {
  const before = await snapshot();
  const second = await api.request('POST', '/admin/migrations/legacy');
  assert.equal(second.status, 200);
  assert.deepEqual(second.json, first.json);
  assert.deepEqual(await snapshot(), before);
});

test('a rerun creates nothing newer than a subscription started after the migration', async () => {
  const res = await api.request('POST', '/subscriptions', { body: { customer_email: 'hana.suzuki@example.com', plan_id: 'pro-monthly' } });
  assert.equal(res.status, 201);
  await api.request('POST', '/admin/migrations/legacy');
  assert.deepEqual(await statusOf('hana.suzuki@example.com'), { status: 'pending', plan_id: 'pro-monthly' });
  const avery = await api.request('POST', '/subscriptions', { body: { customer_email: 'avery.chen@example.com', plan_id: 'basic-monthly' } });
  assert.equal(avery.status, 409, 'a migrated active subscription counts as active');
});
