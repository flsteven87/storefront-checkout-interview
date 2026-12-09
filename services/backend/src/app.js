// HTTP layer of the store API: routing, JSON bodies, CORS and the SPEC 8 error shape.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { importPlans, importProducts } from './catalog.js';
import { planLegacyMigration } from './legacy.js';
import { signatureProblem } from './signature.js';
import { createStore, HttpError } from './store.js';

export function createBackend({ dataDir, gateway, webhookSecret, legacySecret, frontendUrl = 'http://localhost:3000', now = () => Date.now() }) {
  const productImport = importProducts(readFileSync(join(dataDir, 'products.csv'), 'utf8'));
  const planImport = importPlans(readFileSync(join(dataDir, 'plans.csv'), 'utf8'));
  const store = createStore({ products: productImport.products, plans: planImport.plans, gateway, webhookSecret, legacySecret, dataDir, now });
  const importReport = { products: productImport.report, plans: planImport.report };

  const routes = [
    ['GET', /^\/health$/, () => [200, { status: 'ok' }]],
    ['GET', /^\/products$/, () => [200, store.listProducts()]],
    ['GET', /^\/products\/([^/]+)$/, ({ params }) => [200, store.getProduct(params[0])]],
    ['POST', /^\/products$/, ({ json }) => [201, store.addProduct(json())]],
    ['POST', /^\/products\/([^/]+)\/restock$/, ({ params, json }) => [200, store.restock(params[0], json())]],
    ['POST', /^\/orders$/, async ({ json }) => [201, await store.createOrder(json())]],
    ['GET', /^\/orders\/([^/]+)$/, ({ params }) => [200, store.getOrder(params[0])]],
    ['POST', /^\/subscriptions$/, async ({ json }) => [201, await store.createSubscription(json())]],
    ['GET', /^\/customers\/([^/]+)\/subscription$/, ({ params }) => [200, store.customerSubscription(params[0])]],
    ['GET', /^\/plans$/, () => [200, store.listPlans()]],
    ['GET', /^\/admin\/import-report$/, () => [200, importReport]],
    ['POST', /^\/admin\/migrations\/legacy$/, () => {
      const migration = planLegacyMigration({
        customersCsv: readFileSync(join(dataDir, 'customers.csv'), 'utf8'),
        eventsJsonl: readFileSync(join(dataDir, 'legacy_payment_events.jsonl'), 'utf8'),
        plans: planImport.plans,
        secret: legacySecret,
      });
      store.applyLegacyMigration(migration);
      return [200, migration.report];
    }],
    ['POST', /^\/webhooks\/payments$/, ({ raw, headers }) => {
      const problem = signatureProblem(raw, headers['x-payment-signature'], webhookSecret, { nowSec: Math.floor(now() / 1000) });
      if (problem) throw new HttpError(401, 'invalid_signature', problem);
      const evt = parseEvent(raw);
      const result = store.receiveEvent(evt);
      if (result.reason) console.warn(`[backend] webhook ${evt.id} (${evt.type}) changed nothing: ${result.reason}`);
      return [200, { received: true }];
    }],
  ];

  async function handle(req, res) {
    res.setHeader('Access-Control-Allow-Origin', frontendUrl);
    res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key');
      res.setHeader('Access-Control-Max-Age', '600');
      res.writeHead(204).end();
      return;
    }
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      const route = routes.find(([method, pattern]) => method === req.method && pattern.test(path));
      if (!route) throw new HttpError(404, 'not_found', `No route for ${req.method} ${path}`);
      const params = route[1].exec(path).slice(1).map(decodeURIComponent);
      const raw = await readBody(req);
      const [status, body] = await route[2]({ params, raw, headers: req.headers, json: () => parseJson(raw) });
      send(res, status, body);
    } catch (err) {
      if (err instanceof HttpError) send(res, err.status, { error: { code: err.code, message: err.message } });
      else {
        console.error('[backend] unexpected error:', err);
        send(res, 500, { error: { code: 'internal_error', message: 'Something went wrong on our side' } });
      }
    }
  }

  return { handle, store };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseJson(raw) {
  try {
    const value = JSON.parse(raw.toString('utf8'));
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value;
  } catch {
    throw new HttpError(400, 'invalid_json', 'The request body must be a JSON object');
  }
}

// Only called after the signature is verified on the raw bytes.
function parseEvent(raw) {
  const evt = parseJson(raw);
  if (typeof evt.id !== 'string' || typeof evt.type !== 'string' || !Number.isFinite(evt.created) || typeof evt.data !== 'object' || evt.data === null)
    throw new HttpError(400, 'malformed_event', 'The event needs id, type, created and data');
  return evt;
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}
