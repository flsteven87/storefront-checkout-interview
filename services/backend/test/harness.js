// Starts the backend in-process on a free port. The payment service is the system boundary, so
// tests pass a fake gateway that records what the backend asked for.
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createBackend } from '../src/app.js';

export const DATA_DIR = fileURLToPath(new URL('../../../data/', import.meta.url));
export const WEBHOOK_SECRET = 'whsec_unit_test';

export function fakeGateway() {
  const byKey = new Map();
  const calls = [];
  let n = 0;
  return {
    calls,
    async createPayment(request, idempotencyKey) {
      calls.push({ request, idempotencyKey });
      if (byKey.has(idempotencyKey)) return byKey.get(idempotencyKey);
      n += 1;
      const payment = { id: `pay_fake_${n}`, client_secret: `pay_fake_${n}_secret`, ...request };
      byKey.set(idempotencyKey, payment);
      return payment;
    },
  };
}

export async function startBackend(options = {}) {
  const gateway = options.gateway ?? fakeGateway();
  const backend = createBackend({ dataDir: DATA_DIR, webhookSecret: WEBHOOK_SECRET, gateway, ...options });
  const server = createServer(backend.handle);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  async function request(method, path, { body, raw, headers = {} } = {}) {
    const init = { method, headers: { ...headers } };
    if (raw !== undefined) init.body = raw;
    else if (body !== undefined) init.body = JSON.stringify(body);
    if (init.body !== undefined) init.headers['content-type'] ??= 'application/json';
    const res = await fetch(url + path, init);
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined, headers: res.headers };
  }
  return { url, gateway, request, close: () => new Promise((r) => server.close(r)) };
}

export function sign(raw, { secret = WEBHOOK_SECRET, t = Math.floor(Date.now() / 1000) } = {}) {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;
}
