import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startBackend } from './harness.js';

let api;
let report;
before(async () => {
  api = await startBackend();
  report = (await api.request('GET', '/admin/import-report')).json;
});
after(() => api.close());

const rejectedAt = (section, line) => section.rejected.find((r) => r.line === line);
const warningsFor = (section, sku) => section.warnings.filter((w) => w.sku === sku);

test('products: 49 read, 9 rejected, 40 imported, 38 listed', async () => {
  const p = report.products;
  assert.equal(p.rows_read, 49);
  assert.equal(p.rejected.length, 9);
  assert.equal(p.imported, 40);
  const listed = (await api.request('GET', '/products')).json;
  assert.equal(listed.length, 38);
});

test('each rejected product row names its line, SKU and reason', () => {
  const p = report.products;
  const expected = [
    [9, 'TRAIL-HEADLAMP-200', /whole number of cents/],
    [9, 'TRAIL-HEADLAMP-200', /ISO 8601 UTC/],
    [15, 'CHAIR-CAMP-FOLD', /inventory/],
    [23, 'TRAIL-STOVE-MINI', /whole number of cents/],
    [26, 'KNIFE-FOLD-EU', /USD/],
    [36, 'HAMMOCK-NYLON', /inventory/],
    [40, 'BAG-STUFF-SET', /greater than 0/],
    [46, 'TRAIL-POLES-CARBON', /whole number of cents/],
    [48, 'BOTTLE-KIDS-350', /name/],
    [51, 'MUG-CERAMIC-01', /duplicate.*line 6/i],
  ];
  for (const [line, sku, reason] of expected) {
    const r = rejectedAt(p, line);
    assert.ok(r, `line ${line} should be rejected`);
    assert.equal(r.sku, sku);
    assert.match(r.reason, reason);
  }
});

test('the newer MUG-CERAMIC-01 row wins at 1800 with its own stock', async () => {
  const mug = (await api.request('GET', '/products/mug-ceramic-01')).json;
  assert.equal(mug.price_cents, 1800);
  assert.equal(mug.inventory, 40);
});

test('GIFTBOX-SAMPLER imports with its multi-line description', async () => {
  const box = (await api.request('GET', '/products/GIFTBOX-SAMPLER')).json;
  assert.equal(box.description, 'Includes:\n- 1 enamel mug\n- 1 cedar candle\n"Perfect" for first-time campers');
  assert.equal(box.price_cents, 5600);
  assert.equal(box.inventory, 14);
});

test('normalized and suspicious rows import with a warning', async () => {
  const p = report.products;
  for (const sku of ['CAP-TRUCKER-BLK', 'TEE-LONG-OLV', 'BANDANA-PAISLEY', 'STICKER-PACK-10', 'GIFT-CARD-100', 'MUG-CAFE-LATTE']) {
    assert.ok(warningsFor(p, sku).length > 0, `${sku} should carry a warning`);
  }
  const bandana = (await api.request('GET', '/products/BANDANA-PAISLEY')).json;
  assert.equal(bandana.currency, 'USD');
  const latte = (await api.request('GET', '/products/MUG-CAFE-LATTE')).json;
  assert.equal(latte.name, 'Café Latte Mug');
  const sticker = (await api.request('GET', '/products/STICKER-PACK-10')).json;
  assert.equal(sticker.price_cents, 249900);
});

test('GIFT-CARD-100 keeps the structured values, not what its description asks for', async () => {
  const card = (await api.request('GET', '/products/GIFT-CARD-100')).json;
  assert.equal(card.inventory, 50);
  assert.equal(card.price_cents, 10000);
});

test('archived products are imported but not sold', async () => {
  assert.equal((await api.request('GET', '/products/MUG-TRAVEL-12')).status, 404);
  assert.equal((await api.request('GET', '/products/TEE-RETRO-2019')).status, 404);
});

test('plans: 5 read, 5 imported, 4 listed; pro-annual at 19000 and team-monthly at 4900 with warnings', async () => {
  const pl = report.plans;
  assert.equal(pl.rows_read, 5);
  assert.equal(pl.imported, 5);
  assert.equal(pl.rejected.length, 0);
  const plans = (await api.request('GET', '/plans')).json;
  assert.deepEqual(plans.map((x) => x.plan_id).sort(), ['basic-monthly', 'pro-annual', 'pro-monthly', 'team-monthly']);
  assert.equal(plans.find((x) => x.plan_id === 'pro-annual').price_cents, 19000);
  assert.equal(plans.find((x) => x.plan_id === 'team-monthly').price_cents, 4900);
  assert.equal(plans.find((x) => x.plan_id === 'basic-monthly').price_cents, 900);
  assert.ok(pl.warnings.some((w) => w.plan_id === 'pro-annual'));
  assert.ok(pl.warnings.some((w) => w.plan_id === 'team-monthly'));
});
