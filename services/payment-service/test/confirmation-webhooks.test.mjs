import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signature } from '../../../tests/lib/helpers.mjs';
import { SECRET, parseSignature, startReceiver } from './receiver.mjs';
import { startService } from './service.mjs';

test('confirming sends a signed payment.succeeded event dated at confirmation that echoes the metadata', async (t) => {
  const receiver = await startReceiver(t);
  let clock = 1_763_550_000;
  const svc = await startService(t, receiver.url, { nowSeconds: () => clock });
  const payment = (await svc.create()).json;
  clock += 42; // confirmation happens later than creation
  await svc.confirm(payment, '4242 4242 4242 4242');
  await svc.app.settle();

  assert.equal(receiver.deliveries.length, 1);
  const { raw, signature: header } = receiver.deliveries[0];
  assert.equal(header, signature(raw, { secret: SECRET, t: Number(parseSignature(header).t) }));
  const event = JSON.parse(raw);
  assert.match(event.id, /^evt_/);
  assert.equal(event.type, 'payment.succeeded');
  assert.equal(event.created, 1_763_550_042, 'created is the confirmation time');
  assert.deepEqual(event.data, {
    payment_id: payment.id,
    status: 'succeeded',
    amount_cents: 4800,
    currency: 'USD',
    failure_reason: null,
    metadata: { order_id: 'ord_1' },
  });
});

test('a declined card sends payment.failed with its reason', async (t) => {
  const receiver = await startReceiver(t);
  const svc = await startService(t, receiver.url);
  await svc.confirm((await svc.create()).json, '4000 0000 0000 9995');
  await svc.app.settle();
  const event = JSON.parse(receiver.deliveries[0].raw);
  assert.equal(event.type, 'payment.failed');
  assert.equal(event.data.status, 'failed');
  assert.equal(event.data.failure_reason, 'insufficient_funds');
});

test('card 4000 0000 0000 0077 delivers the same event id twice', async (t) => {
  const receiver = await startReceiver(t);
  const svc = await startService(t, receiver.url);
  const res = await svc.confirm((await svc.create()).json, '4000 0000 0000 0077');
  assert.equal(res.json.status, 'succeeded');
  await svc.app.settle();
  assert.equal(receiver.deliveries.length, 2);
  const [a, b] = receiver.deliveries.map((d) => JSON.parse(d.raw));
  assert.equal(a.id, b.id);
  assert.equal(a.type, 'payment.succeeded');
});

test('a rejected confirmation sends no event', async (t) => {
  const receiver = await startReceiver(t);
  const svc = await startService(t, receiver.url);
  const payment = (await svc.create()).json;
  assert.equal((await svc.confirm({ ...payment, client_secret: 'nope' }, '4242424242424242')).status, 401);
  assert.equal((await svc.confirm(payment, '1234')).status, 400);
  await svc.app.settle();
  await new Promise((resolve) => setTimeout(resolve, 100)); // room for any stray delivery to land
  assert.equal(receiver.deliveries.length, 0);
});
