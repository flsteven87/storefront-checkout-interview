import { test } from 'node:test';
import assert from 'node:assert/strict';
import { payForOrder, subscribeToPlan } from '../public/flows.js';

const CARD = '4242 4242 4242 4242';
const FAST = { intervalMs: 1, timeoutMs: 1000 };

/**
 * Fake backend and payment service. `results` is the sequence of statuses GET returns after confirmation.
 * Every call is recorded so the tests can see what went where.
 */
function fakes({ created, poll: statuses, confirmResult = { status: 'succeeded', failure_reason: null, card_last4: '4242' } }) {
  const backendCalls = [];
  const confirmCalls = [];
  let reads = 0;
  const backend = async (method, path, body) => {
    backendCalls.push({ method, path, body });
    if (method === 'POST') return created;
    const status = statuses[Math.min(reads, statuses.length - 1)];
    reads += 1;
    return { ...created, status };
  };
  const confirmPayment = async (payment, cardNumber) => {
    confirmCalls.push({ payment, cardNumber });
    return confirmResult;
  };
  return { deps: { backend, confirmPayment, pollOptions: FAST }, backendCalls, confirmCalls };
}

const order = {
  order_id: 'ord_1',
  status: 'pending_payment',
  customer_email: 'sam@example.com',
  amount_cents: 4800,
  payment: { id: 'pay_1', client_secret: 'pay_1_secret' },
};

test('checkout sends the card number to the payment service only, never to the backend', async () => {
  const f = fakes({ created: order, poll: ['paid'] });
  await payForOrder(f.deps, { email: 'sam@example.com', items: [{ sku: 'TEE', quantity: 2 }], card: CARD });
  assert.deepEqual(f.backendCalls[0], {
    method: 'POST',
    path: '/orders',
    body: { customer_email: 'sam@example.com', items: [{ sku: 'TEE', quantity: 2 }] },
  });
  assert.doesNotMatch(JSON.stringify(f.backendCalls), /4242/);
  assert.deepEqual(f.confirmCalls, [{ payment: order.payment, cardNumber: '4242424242424242' }]);
});

test('checkout result is the order status from the backend, polled until it leaves pending_payment', async () => {
  // The payment service says succeeded, but the order is only paid when the backend says so.
  const f = fakes({ created: order, poll: ['pending_payment', 'pending_payment', 'payment_failed'] });
  const seen = [];
  const result = await payForOrder(f.deps, { email: 'sam@example.com', items: [{ sku: 'TEE', quantity: 1 }], card: CARD, onStatus: (o) => seen.push(o.status) });
  assert.equal(result.order.status, 'payment_failed');
  assert.equal(f.backendCalls.filter((c) => c.method === 'GET' && c.path === '/orders/ord_1').length, 3);
  assert.deepEqual(seen, ['pending_payment', 'pending_payment', 'pending_payment', 'payment_failed']);
});

test('checkout gives up waiting after the timeout and reports the order still pending', async () => {
  const f = fakes({ created: order, poll: ['pending_payment'] });
  f.deps.pollOptions = { intervalMs: 5, timeoutMs: 30 };
  const result = await payForOrder(f.deps, { email: 'sam@example.com', items: [{ sku: 'TEE', quantity: 1 }], card: CARD });
  assert.equal(result.order.status, 'pending_payment');
});

const sub = {
  subscription_id: 'sub_1',
  status: 'pending',
  customer_email: 'sam@example.com',
  plan_id: 'basic-monthly',
  payment: { id: 'pay_2', client_secret: 'pay_2_secret' },
};

test('subscribe sends the card to the payment service only and polls the customer subscription until it leaves pending', async () => {
  const f = fakes({ created: sub, poll: ['pending', 'active'] });
  const result = await subscribeToPlan(f.deps, { email: 'Sam@Example.com', planId: 'basic-monthly', card: CARD });
  assert.deepEqual(f.backendCalls[0], {
    method: 'POST',
    path: '/subscriptions',
    body: { customer_email: 'Sam@Example.com', plan_id: 'basic-monthly' },
  });
  assert.doesNotMatch(JSON.stringify(f.backendCalls), /4242/);
  assert.equal(f.confirmCalls[0].cardNumber, '4242424242424242');
  assert.equal(f.backendCalls[1].path, '/customers/Sam%40Example.com/subscription');
  assert.equal(result.subscription.status, 'active');
});

test('a failed confirmation call stops the flow before any polling', async () => {
  const f = fakes({ created: order, poll: ['paid'] });
  f.deps.confirmPayment = async () => {
    throw new Error('The client secret does not match this payment');
  };
  await assert.rejects(payForOrder(f.deps, { email: 'sam@example.com', items: [{ sku: 'TEE', quantity: 1 }], card: CARD }), /client secret/);
  assert.equal(f.backendCalls.length, 1);
});
