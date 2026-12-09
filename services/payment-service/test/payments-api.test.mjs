import { ServerResponse } from "node:http";
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startService } from './service.mjs';

const FULL_CARD = /4242\s*4242\s*4242\s*4242|4000\s*0000\s*0000\s*0077/;

test('the full card number never appears in a response, a GET or the logs', async (t) => {
  const svc = await startService(t);
  for (const card of ['4242 4242 4242 4242', '4000000000000077']) {
    const payment = (await svc.create()).json;
    const confirmed = await svc.confirm(payment, card);
    assert.equal(confirmed.status, 200);
    assert.doesNotMatch(confirmed.text, FULL_CARD);
    const read = await svc.call('GET', `/payments/${payment.id}`, { headers: svc.auth });
    assert.equal(read.status, 200);
    assert.doesNotMatch(read.text, FULL_CARD);
    assert.equal(read.json.card_last4, card.slice(-4));
    assert.equal(read.json.client_secret, undefined, 'GET does not hand out the client secret');
  }
  await svc.app.settle();
  assert.ok(svc.logs.some((line) => line.includes('/confirm')), 'confirm requests are logged');
  assert.doesNotMatch(svc.logs.join('\n'), FULL_CARD);
});

test('two concurrent creates with the same Idempotency-Key return one payment', async (t) => {
  const svc = await startService(t);
  const headers = { 'idempotency-key': 'order-ord_1' };
  const results = await Promise.all(Array.from({ length: 5 }, () => svc.create({}, headers)));
  const ids = new Set(results.map((r) => r.json.id));
  assert.equal(ids.size, 1, `expected one payment, got ${[...ids]}`);
  const other = await svc.create({}, { 'idempotency-key': 'order-ord_2' });
  assert.ok(!ids.has(other.json.id), 'a different key creates a new payment');
});

test('GET /payments/{id} needs the API key and 404s an unknown payment', async (t) => {
  const svc = await startService(t);
  const payment = (await svc.create()).json;
  assert.equal((await svc.call('GET', `/payments/${payment.id}`)).status, 401);
  assert.equal((await svc.call('GET', `/payments/${payment.id}`, { headers: { authorization: 'Bearer sk_wrong' } })).status, 401);
  assert.equal((await svc.call('GET', '/payments/pay_missing', { headers: svc.auth })).status, 404);
});

test('errors use the SPEC 8 shape and a body that is not JSON is a 400', async (t) => {
  const svc = await startService(t);
  const bad = await svc.call('POST', '/payments', { body: { amount_cents: 0, currency: 'USD' }, headers: svc.auth });
  assert.equal(bad.status, 400);
  assert.equal(typeof bad.json.error.code, 'string');
  assert.equal(typeof bad.json.error.message, 'string');
  const notJson = await fetch(`${svc.base}/payments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...svc.auth },
    body: '{"amount_cents": 100,',
  });
  assert.equal(notJson.status, 400);
  assert.equal((await notJson.json()).error.code, 'invalid_json');
});

test('a request-target parsing failure returns a JSON client error', async (t) => {
  const svc = await startService(t);
  const req = { method: 'GET', headers: {}, url: { toString() { throw new TypeError('simulated invalid URL'); } } };
  const res = new ServerResponse(req);
  let body;
  res.end = (value) => { body = JSON.parse(value); };
  await svc.app.handler(req, res);
  assert.equal(res.statusCode, 400);
  assert.equal(body.error.code, 'invalid_url');
});
