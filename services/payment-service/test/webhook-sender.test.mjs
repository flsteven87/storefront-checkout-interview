import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWebhookSender } from '../src/webhooks.js';
import { signature } from '../../../tests/lib/helpers.mjs';
import { SECRET, parseSignature, startReceiver } from './receiver.mjs';

const RAW = JSON.stringify({ id: 'evt_1', type: 'payment.succeeded', created: 1_763_550_000, data: {} });

test('the signature header verifies with the SPEC 5 formula over the exact body', async (t) => {
  const receiver = await startReceiver(t);
  const sender = createWebhookSender({ url: receiver.url, secret: SECRET, nowSeconds: () => 1_763_550_000 });
  assert.equal(await sender.deliver('evt_1', RAW), true);
  const [{ raw, signature: header }] = receiver.deliveries;
  assert.equal(raw, RAW);
  assert.equal(header, signature(RAW, { secret: SECRET, t: 1_763_550_000 }));
});

test('a receiver answering 500 gets at least 3 retries, each signed with a fresh t', async (t) => {
  const receiver = await startReceiver(t, () => 500);
  let clock = 1_763_550_000;
  // Every read of the clock moves it on, as real time does between retries.
  const sender = createWebhookSender({ url: receiver.url, secret: SECRET, baseDelayMs: 5, nowSeconds: () => clock++ });
  assert.equal(await sender.deliver('evt_1', RAW), false);

  assert.ok(receiver.deliveries.length >= 4, `expected 1 attempt + at least 3 retries, got ${receiver.deliveries.length}`);
  const stamps = receiver.deliveries.map((d) => parseSignature(d.signature).t);
  assert.equal(new Set(stamps).size, stamps.length, `each attempt needs its own t, got ${stamps}`);
  for (const d of receiver.deliveries) {
    assert.equal(d.raw, RAW, 'retries resend the same event body');
    assert.equal(d.signature, signature(d.raw, { secret: SECRET, t: Number(parseSignature(d.signature).t) }));
  }
});

test('retries back off: each wait is longer than the one before', async (t) => {
  const times = [];
  const receiver = await startReceiver(t, () => {
    times.push(Date.now());
    return 503;
  });
  const sender = createWebhookSender({ url: receiver.url, secret: SECRET, retries: 3, baseDelayMs: 40 });
  await sender.deliver('evt_1', RAW);
  const gaps = times.slice(1).map((time, i) => time - times[i]);
  assert.equal(gaps.length, 3);
  for (let i = 1; i < gaps.length; i += 1) assert.ok(gaps[i] > gaps[i - 1] + 20, `gaps should grow: ${gaps}`);
});

test('delivery stops once the receiver answers 2xx, and a timeout counts as a failure', async (t) => {
  const receiver = await startReceiver(t, (n) => (n === 1 ? 'hang' : n === 2 ? 503 : 204));
  const sender = createWebhookSender({ url: receiver.url, secret: SECRET, baseDelayMs: 5, timeoutMs: 100 });
  const outcome = await Promise.race([
    sender.deliver('evt_1', RAW),
    new Promise((resolve) => setTimeout(() => resolve('still waiting on the hung attempt'), 2000)),
  ]);
  assert.equal(outcome, true);
  assert.equal(receiver.deliveries.length, 3);
});

test('a receiver that is down counts as a failure and is retried', async () => {
  const lines = [];
  const sender = createWebhookSender({ url: 'http://127.0.0.1:9/webhooks/payments', secret: SECRET, retries: 3, baseDelayMs: 1, log: (l) => lines.push(l) });
  assert.equal(await sender.deliver('evt_1', RAW), false);
  assert.equal(lines.filter((l) => /attempt \d+:/.test(l)).length, 4);
});
