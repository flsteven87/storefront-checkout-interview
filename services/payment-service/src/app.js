import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createWebhookSender } from './webhooks.js';

const MAX_BODY_BYTES = 64 * 1024;

// SPEC 4 test cards. Any other 16 digits is declined.
const TEST_CARDS = {
  '4242424242424242': { status: 'succeeded', failure_reason: null, deliveries: 1 },
  '4000000000000002': { status: 'failed', failure_reason: 'card_declined', deliveries: 1 },
  '4000000000009995': { status: 'failed', failure_reason: 'insufficient_funds', deliveries: 1 },
  '4000000000000077': { status: 'succeeded', failure_reason: null, deliveries: 2 },
};
const OTHER_CARD = { status: 'failed', failure_reason: 'card_declined', deliveries: 1 };

const newId = (prefix) => `${prefix}_${randomBytes(12).toString('hex')}`;

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'body_too_large', 'Request body is too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim() === '') return resolve({});
      try {
        const value = JSON.parse(text);
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
          throw new Error('not an object');
        }
        resolve(value);
      } catch {
        reject(new HttpError(400, 'invalid_json', 'Request body must be a JSON object'));
      }
    });
    req.on('error', reject);
  });
}

/** The payment as GET returns it: never the card number, never the client secret. */
function publicView(p) {
  return {
    id: p.id,
    status: p.status,
    amount_cents: p.amount_cents,
    currency: p.currency,
    description: p.description,
    metadata: p.metadata,
    created: p.created,
    failure_reason: p.failure_reason,
    card_last4: p.card_last4,
  };
}

export function createPaymentApp({
  apiKey,
  webhookSecret,
  webhookUrl,
  frontendUrl,
  webhook = {},
  nowSeconds = () => Math.floor(Date.now() / 1000),
  log = (line) => console.log(line),
}) {
  const payments = new Map();
  const idempotencyKeys = new Map();
  const sender = createWebhookSender({ url: webhookUrl, secret: webhookSecret, nowSeconds, log, ...webhook });
  const pendingDeliveries = new Set();

  function requireApiKey(req) {
    const header = req.headers.authorization ?? '';
    const match = /^Bearer (.+)$/.exec(header);
    if (!match || !safeEqual(match[1], apiKey)) {
      throw new HttpError(401, 'unauthorized', 'A valid API key is required');
    }
  }

  function createPayment(body, idempotencyKey) {
    // Everything from the lookup to the insert runs synchronously, so two concurrent requests with the
    // same key cannot both miss the lookup: the second one always sees the first one's payment.
    if (idempotencyKey !== undefined && idempotencyKeys.has(idempotencyKey)) {
      return payments.get(idempotencyKeys.get(idempotencyKey));
    }
    const { amount_cents, currency, description = null, metadata = {} } = body;
    if (!Number.isSafeInteger(amount_cents) || amount_cents <= 0) {
      throw new HttpError(400, 'invalid_amount', 'amount_cents must be a positive integer');
    }
    if (currency !== 'USD') throw new HttpError(400, 'invalid_currency', 'currency must be USD');
    if (description !== null && typeof description !== 'string') {
      throw new HttpError(400, 'invalid_description', 'description must be a string');
    }
    if (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata)) {
      throw new HttpError(400, 'invalid_metadata', 'metadata must be an object');
    }
    const id = newId('pay');
    const payment = {
      id,
      status: 'requires_confirmation',
      amount_cents,
      currency,
      description,
      metadata,
      client_secret: `${id}_secret_${randomBytes(16).toString('hex')}`,
      created: nowSeconds(),
      failure_reason: null,
      card_last4: null,
    };
    payments.set(id, payment);
    if (idempotencyKey !== undefined) idempotencyKeys.set(idempotencyKey, id);
    return payment;
  }

  function confirmPayment(id, body) {
    const payment = payments.get(id);
    if (!payment) throw new HttpError(404, 'payment_not_found', `No payment ${id}`);
    if (typeof body.client_secret !== 'string' || !safeEqual(body.client_secret, payment.client_secret)) {
      throw new HttpError(401, 'invalid_client_secret', 'The client secret does not match this payment');
    }
    if (payment.status !== 'requires_confirmation') {
      throw new HttpError(409, 'already_confirmed', `Payment ${id} was already confirmed`);
    }
    const digits = typeof body.card_number === 'string' ? body.card_number.replace(/ /g, '') : '';
    if (!/^\d{16}$/.test(digits)) {
      throw new HttpError(400, 'invalid_card_number', 'card_number must be 16 digits');
    }
    const outcome = TEST_CARDS[digits] ?? OTHER_CARD;
    payment.status = outcome.status;
    payment.failure_reason = outcome.failure_reason;
    payment.card_last4 = digits.slice(-4);

    const event = {
      id: newId('evt'),
      type: outcome.status === 'succeeded' ? 'payment.succeeded' : 'payment.failed',
      created: nowSeconds(),
      data: {
        payment_id: payment.id,
        status: payment.status,
        amount_cents: payment.amount_cents,
        currency: payment.currency,
        failure_reason: payment.failure_reason,
        metadata: payment.metadata,
      },
    };
    const rawBody = JSON.stringify(event);
    for (let i = 0; i < outcome.deliveries; i += 1) {
      const delivery = sender.deliver(event.id, rawBody);
      pendingDeliveries.add(delivery);
      delivery.finally(() => pendingDeliveries.delete(delivery));
    }

    return {
      id: payment.id,
      status: payment.status,
      failure_reason: payment.failure_reason,
      card_last4: payment.card_last4,
      amount_cents: payment.amount_cents,
      currency: payment.currency,
    };
  }

  function setCors(req, res) {
    if (req.headers.origin === frontendUrl) {
      res.setHeader('access-control-allow-origin', frontendUrl);
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
      res.setHeader('access-control-allow-headers', 'Content-Type, Authorization, Idempotency-Key');
      res.setHeader('access-control-max-age', '600');
    }
    res.setHeader('vary', 'Origin');
  }

  async function route(req, pathname) {
    const method = req.method;

    if (method === 'GET' && pathname === '/health') return [200, { status: 'ok' }];

    if (pathname === '/payments' && method === 'POST') {
      requireApiKey(req);
      const body = await readJson(req);
      const key = req.headers['idempotency-key'];
      return [201, createPayment(body, key === undefined || key === '' ? undefined : key)];
    }

    const confirm = /^\/payments\/([^/]+)\/confirm$/.exec(pathname);
    if (confirm && method === 'POST') {
      const body = await readJson(req);
      return [200, confirmPayment(decodeURIComponent(confirm[1]), body)];
    }

    const read = /^\/payments\/([^/]+)$/.exec(pathname);
    if (read && method === 'GET') {
      requireApiKey(req);
      const payment = payments.get(decodeURIComponent(read[1]));
      if (!payment) throw new HttpError(404, 'payment_not_found', 'No such payment');
      return [200, publicView(payment)];
    }

    throw new HttpError(404, 'not_found', `No route for ${method} ${pathname}`);
  }

  async function handler(req, res) {
    setCors(req, res);
    let path;
    try {
      path = new URL(req.url, 'http://localhost').pathname;
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({
        error: { code: 'invalid_url', message: 'Invalid request URL' },
      }));
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      log(`${req.method} ${path} 204`);
      return;
    }
    let status;
    let payload;
    try {
      [status, payload] = await route(req, path);
    } catch (err) {
      if (!(err instanceof HttpError)) log(`internal error: ${err.stack ?? err}`);
      status = err instanceof HttpError ? err.status : 500;
      payload = {
        error: err instanceof HttpError
          ? { code: err.code, message: err.message }
          : { code: 'internal_error', message: 'Something went wrong' },
      };
    }
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
    // Request bodies are never logged: the confirm body carries the card number.
    log(`${req.method} ${path} ${status}`);
  }

  return {
    handler,
    server: () => createServer(handler),
    /** Resolves when every webhook delivery started so far has finished (for tests and shutdown). */
    settle: () => Promise.allSettled([...pendingDeliveries]),
  };
}
