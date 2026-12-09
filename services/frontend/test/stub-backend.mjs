// Test fixture, not shipped: a small backend that answers with the SPEC 3 example shapes so the pages can be
// exercised before the real backend (milestone M2) is merged. Orders and subscriptions use the real payment
// service; webhooks are applied without checking the signature, which only the real backend must do.
//
//   node services/frontend/test/stub-backend.mjs        # listens on :4000
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const PAYMENT_URL = process.env.PAYMENT_URL ?? 'http://localhost:4242';
const PAYMENT_API_KEY = process.env.PAYMENT_API_KEY ?? 'sk_test_pinecone_local';
const FRONTEND_URL = process.env.FRONTEND_URL ?? 'http://localhost:3000';

const seedProducts = () => [
  { sku: 'TEE-CLASSIC-BLK', name: 'Classic Tee - Black', description: 'Heavyweight 220 gsm cotton tee.', category: 'apparel', price_cents: 2400, currency: 'USD', inventory: 120 },
  { sku: 'MUG-CERAMIC-01', name: 'Camp Mug', description: 'Enamel-look ceramic mug, 350 ml.', category: 'kitchen', price_cents: 1800, currency: 'USD', inventory: 3 },
  { sku: 'BOTTLE-STEEL-750', name: 'Steel Bottle 750 ml', description: 'Double-wall insulated bottle.', category: 'hydration', price_cents: 3200, currency: 'USD', inventory: 0 },
  { sku: 'STICKER-PACK-10', name: 'Sticker Pack', description: 'Ten weatherproof stickers.', category: 'accessories', price_cents: 249900, currency: 'USD', inventory: 40 },
];

const PLANS = [
  { plan_id: 'basic-monthly', name: 'Basic Monthly', price_cents: 900, currency: 'USD', interval: 'month' },
  { plan_id: 'pro-monthly', name: 'Pro Monthly', price_cents: 1900, currency: 'USD', interval: 'month' },
  { plan_id: 'pro-annual', name: 'Pro Annual', price_cents: 19000, currency: 'USD', interval: 'year' },
];

const IMPORT_REPORT = {
  products: {
    rows_read: 49,
    imported: 40,
    rejected: [
      { line: 9, sku: 'TRAIL-HEADLAMP-200', reason: 'price_cents "34.5" is not a whole number of cents' },
      { line: 51, sku: 'MUG-CERAMIC-01', reason: 'Duplicate SKU; the newer row on line 6 was kept' },
      { line: 23, sku: null, reason: 'name is empty' },
    ],
    warnings: [
      { line: 42, sku: 'STICKER-PACK-10', message: 'Price 249900 cents looks implausible; imported as written' },
      { line: 45, sku: 'HAT-WOOL-01', message: 'Repaired a mis-encoded name' },
      { extra: 'an entry in an unexpected shape' },
    ],
  },
  plans: {
    rows_read: 5,
    imported: 5,
    rejected: [],
    warnings: [{ line: 4, plan_id: 'pro-annual', message: 'Price 1900 corrected to 19000 (annual = 10 x monthly)' }],
  },
};

export function createStubBackend({ log = () => {} } = {}) {
  const products = new Map(seedProducts().map((p) => [p.sku, p]));
  const orders = new Map();
  const subscriptions = [];
  const byPayment = new Map();
  let seq = 0;

  const createPayment = async (amount_cents, metadata) => {
    const res = await fetch(`${PAYMENT_URL}/payments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${PAYMENT_API_KEY}` },
      body: JSON.stringify({ amount_cents, currency: 'USD', metadata }),
    });
    if (!res.ok) throw Object.assign(new Error(`payment service answered ${res.status}`), { status: 502 });
    const { id, client_secret } = await res.json();
    return { id, client_secret };
  };

  const fail = (status, message) => Object.assign(new Error(message), { status });

  async function route(method, path, body) {
    let m;
    if (method === 'GET' && path === '/health') return [200, { status: 'ok' }];
    if (method === 'GET' && path === '/products') return [200, [...products.values()]];
    if (method === 'GET' && path === '/plans') return [200, PLANS];
    if (method === 'GET' && path === '/admin/import-report') return [200, IMPORT_REPORT];
    if (method === 'POST' && path === '/products') {
      const sku = String(body.sku ?? '').trim().toUpperCase();
      if (products.has(sku)) throw fail(409, `SKU ${sku} already exists`);
      const product = { description: null, category: null, ...body, sku };
      products.set(sku, product);
      return [201, product];
    }
    if (method === 'POST' && (m = /^\/products\/([^/]+)\/restock$/.exec(path))) {
      const product = products.get(decodeURIComponent(m[1]).toUpperCase());
      if (!product) throw fail(404, 'Unknown SKU');
      product.inventory += body.quantity;
      return [200, product];
    }
    if (method === 'POST' && path === '/orders') {
      const items = body.items.map(({ sku, quantity }) => {
        const product = products.get(sku);
        if (!product) throw fail(404, `Unknown SKU ${sku}`);
        if (quantity > product.inventory) throw fail(409, `Only ${product.inventory} left of ${sku}`);
        return { sku, quantity, unit_price_cents: product.price_cents };
      });
      const order_id = `ord_${++seq}`;
      const amount_cents = items.reduce((sum, i) => sum + i.unit_price_cents * i.quantity, 0);
      const payment = await createPayment(amount_cents, { order_id });
      const order = { order_id, status: 'pending_payment', customer_email: body.customer_email, items, amount_cents, currency: 'USD', payment };
      orders.set(order_id, order);
      byPayment.set(payment.id, order);
      return [201, order];
    }
    if (method === 'GET' && (m = /^\/orders\/([^/]+)$/.exec(path))) {
      const order = orders.get(decodeURIComponent(m[1]));
      if (!order) throw fail(404, 'Unknown order');
      return [200, { ...order, payment: { id: order.payment.id } }];
    }
    if (method === 'POST' && path === '/subscriptions') {
      const plan = PLANS.find((p) => p.plan_id === body.plan_id);
      if (!plan) throw fail(404, 'Unknown plan');
      const subscription_id = `sub_${++seq}`;
      const payment = await createPayment(plan.price_cents, { subscription_id });
      const sub = { subscription_id, status: 'pending', customer_email: body.customer_email.toLowerCase(), plan_id: plan.plan_id, amount_cents: plan.price_cents, currency: 'USD', payment };
      subscriptions.push(sub);
      byPayment.set(payment.id, sub);
      return [201, sub];
    }
    if (method === 'GET' && (m = /^\/customers\/([^/]+)\/subscription$/.exec(path))) {
      const email = decodeURIComponent(m[1]).toLowerCase();
      const sub = subscriptions.filter((s) => s.customer_email === email).at(-1);
      return [200, sub ? { customer_email: email, status: sub.status, plan_id: sub.plan_id } : { customer_email: email, status: 'none', plan_id: null }];
    }
    if (method === 'POST' && path === '/webhooks/payments') {
      const target = byPayment.get(body.data?.payment_id);
      const ok = body.type === 'payment.succeeded';
      if (target?.order_id && target.status === 'pending_payment') {
        target.status = ok ? 'paid' : 'payment_failed';
        if (ok) for (const item of target.items) products.get(item.sku).inventory -= item.quantity;
      } else if (target?.subscription_id && target.status !== 'active') {
        target.status = ok ? 'active' : 'payment_failed';
      }
      return [200, { received: true }];
    }
    throw fail(404, `No route for ${method} ${path}`);
  }

  return createServer((req, res) => {
    res.setHeader('access-control-allow-origin', FRONTEND_URL);
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    res.setHeader('access-control-allow-headers', 'Content-Type, Authorization, Idempotency-Key');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const path = new URL(req.url, 'http://x').pathname;
      log(`${req.method} ${path} ${raw}`);
      try {
        const [status, payload] = await route(req.method, path, raw ? JSON.parse(raw) : {});
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
      } catch (err) {
        res.writeHead(err.status ?? 500, { 'content-type': 'application/json' })
          .end(JSON.stringify({ error: { code: 'stub_error', message: err.message } }));
      }
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 4000);
  // Logs every request body, so a walkthrough can check that no card number ever reaches the backend.
  createStubBackend({ log: (line) => console.log(line) }).listen(port, () => console.log(`stub backend on :${port}`));
}
