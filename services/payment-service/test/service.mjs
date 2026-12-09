// Test fixture: a payment service on a free port, with helpers to create and confirm payments.
import { createPaymentApp } from '../src/app.js';
import { API_KEY, FRONTEND, SECRET, listen } from './receiver.mjs';

export async function startService(t, receiverUrl = 'http://127.0.0.1:9/unused', options = {}) {
  const logs = [];
  const app = createPaymentApp({
    apiKey: API_KEY,
    webhookSecret: SECRET,
    webhookUrl: receiverUrl,
    frontendUrl: FRONTEND,
    webhook: { baseDelayMs: 5, timeoutMs: 200, retries: 1 },
    nowSeconds: options.nowSeconds,
    log: (line) => logs.push(line),
  });
  const server = app.server();
  const base = await listen(server);
  t.after(() => server.close());
  const call = async (method, path, { body, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, json: text ? JSON.parse(text) : undefined, headers: res.headers };
  };
  const auth = { authorization: `Bearer ${API_KEY}` };
  const create = (body = {}, headers = {}) =>
    call('POST', '/payments', {
      body: { amount_cents: 4800, currency: 'USD', metadata: { order_id: 'ord_1' }, ...body },
      headers: { ...auth, ...headers },
    });
  const confirm = (payment, card) =>
    call('POST', `/payments/${payment.id}/confirm`, { body: { client_secret: payment.client_secret, card_number: card } });
  return { app, base, logs, call, auth, create, confirm };
}
