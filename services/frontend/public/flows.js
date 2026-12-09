// The two payment journeys, with the backend and payment-service calls injected so they can be tested.
import { cardDigits } from './format.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll fn() every intervalMs until done(result) or the time runs out. Returns the last result. */
export async function poll(fn, done, { intervalMs = 1000, timeoutMs = 60_000, onUpdate = () => {} } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (true) {
    try {
      last = await fn();
      onUpdate(last);
      if (done(last)) return last;
    } catch (err) {
      // A blip while polling is not the payment's result; keep asking until the deadline.
      if (Date.now() >= deadline) throw err;
    }
    if (Date.now() >= deadline) return last;
    await sleep(intervalMs);
  }
}

/**
 * Create the order at the backend, confirm its payment at the payment service, then wait for the backend to
 * settle it. The card number goes to confirmPayment only. The confirm response is not the result: the order
 * is paid or declined when the backend has processed the payment webhook.
 */
export async function payForOrder({ backend, confirmPayment, pollOptions }, { email, items, card, onStatus = () => {} }) {
  const created = await backend('POST', '/orders', { customer_email: email, items });
  onStatus(created);
  const confirmation = await confirmPayment(created.payment, cardDigits(card));
  const order = await poll(
    () => backend('GET', `/orders/${encodeURIComponent(created.order_id)}`),
    (o) => o.status !== 'pending_payment',
    { ...pollOptions, onUpdate: onStatus },
  );
  return { order, confirmation };
}

/** Same journey for a subscription: done when the customer's subscription leaves `pending`. */
export async function subscribeToPlan({ backend, confirmPayment, pollOptions }, { email, planId, card, onStatus = () => {} }) {
  const created = await backend('POST', '/subscriptions', { customer_email: email, plan_id: planId });
  onStatus(created);
  const confirmation = await confirmPayment(created.payment, cardDigits(card));
  const subscription = await poll(
    () => backend('GET', `/customers/${encodeURIComponent(email)}/subscription`),
    (s) => s.status !== 'pending',
    { ...pollOptions, onUpdate: onStatus },
  );
  return { subscription, confirmation };
}
