// Test fixture, not shipped: a SPEC 4/5-conformant stand-in for the payment service, used to run the
// acceptance tests 06 and 07 against this backend while the real payment service lives in another milestone.
// Usage: PORT=4342 WEBHOOK_URL=http://localhost:4100/webhooks/payments node test/stub-payment-service.mjs
import { createServer } from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';

const PORT = Number(process.env.PORT ?? 4342);
const API_KEY = process.env.PAYMENT_API_KEY ?? 'sk_test_pinecone_local';
const SECRET = process.env.PAYMENT_WEBHOOK_SECRET ?? 'whsec_test_pinecone_local';
const WEBHOOK_URL = process.env.WEBHOOK_URL ?? 'http://localhost:4000/webhooks/payments';
const FRONTEND_URL = process.env.FRONTEND_URL ?? 'http://localhost:3000';

const payments = new Map();
const byKey = new Map();
const CARDS = {
  '4242424242424242': { status: 'succeeded', failure_reason: null },
  '4000000000000002': { status: 'failed', failure_reason: 'card_declined' },
  '4000000000009995': { status: 'failed', failure_reason: 'insufficient_funds' },
  '4000000000000077': { status: 'succeeded', failure_reason: null, deliveries: 2 },
};
const id = (p) => `${p}_${randomBytes(8).toString('hex')}`;
const view = ({ client_secret, ...p }) => p;

async function deliver(raw, attempt = 0) {
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
  try {
    const res = await fetch(WEBHOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'x-payment-signature': `t=${t},v1=${v1}` }, body: raw });
    if (res.ok) return;
  } catch {}
  if (attempt < 3) setTimeout(() => deliver(raw, attempt + 1), 200 * 2 ** attempt);
}

createServer(async (req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': FRONTEND_URL });
    res.end(JSON.stringify(body));
  };
  const error = (status, message) => send(status, { error: { code: String(status), message } });
  const chunks = [];
  for await (const c of req) chunks.push(c);
  let body = {};
  try {
    body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
  } catch {
    return error(400, 'invalid JSON');
  }
  const path = new URL(req.url, 'http://x').pathname;
  const authed = req.headers.authorization === `Bearer ${API_KEY}`;

  if (req.method === 'GET' && path === '/health') return send(200, { status: 'ok' });
  if (req.method === 'POST' && path === '/payments') {
    if (!authed) return error(401, 'API key required');
    const key = req.headers['idempotency-key'];
    if (key && byKey.has(key)) return send(201, { ...payments.get(byKey.get(key)) });
    if (!Number.isInteger(body.amount_cents) || body.amount_cents <= 0 || body.currency !== 'USD') return error(400, 'bad amount or currency');
    const pid = id('pay');
    const payment = { id: pid, status: 'requires_confirmation', amount_cents: body.amount_cents, currency: 'USD', description: body.description ?? null, metadata: body.metadata ?? {}, client_secret: `${pid}_secret_${randomBytes(8).toString('hex')}`, created: Math.floor(Date.now() / 1000) };
    payments.set(pid, payment);
    if (key) byKey.set(key, pid);
    return send(201, payment);
  }
  let m = /^\/payments\/([^/]+)$/.exec(path);
  if (req.method === 'GET' && m) {
    if (!authed) return error(401, 'API key required');
    const p = payments.get(m[1]);
    return p ? send(200, view(p)) : error(404, 'no such payment');
  }
  m = /^\/payments\/([^/]+)\/confirm$/.exec(path);
  if (req.method === 'POST' && m) {
    const p = payments.get(m[1]);
    if (!p) return error(404, 'no such payment');
    if (body.client_secret !== p.client_secret) return error(401, 'wrong client_secret');
    const digits = String(body.card_number ?? '').replace(/ /g, '');
    if (!/^\d{16}$/.test(digits)) return error(400, 'card number must be 16 digits');
    if (p.status !== 'requires_confirmation') return error(409, 'already confirmed');
    const outcome = CARDS[digits] ?? { status: 'failed', failure_reason: 'card_declined' };
    Object.assign(p, { status: outcome.status, failure_reason: outcome.failure_reason, card_last4: digits.slice(-4) });
    const raw = JSON.stringify({
      id: id('evt'),
      type: `payment.${outcome.status}`,
      created: Math.floor(Date.now() / 1000),
      data: { payment_id: p.id, status: p.status, amount_cents: p.amount_cents, currency: p.currency, failure_reason: p.failure_reason, metadata: p.metadata },
    });
    for (let i = 0; i < (outcome.deliveries ?? 1); i++) setTimeout(() => deliver(raw), 50 + i * 300);
    return send(200, { id: p.id, status: p.status, failure_reason: p.failure_reason, card_last4: p.card_last4, amount_cents: p.amount_cents, currency: p.currency });
  }
  return error(404, 'not found');
}).listen(PORT, () => console.log(`[stub-payment-service] listening on http://localhost:${PORT}, webhooks to ${WEBHOOK_URL}`));
