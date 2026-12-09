// Startup import of products.csv and plans.csv. Every record ends up either imported or rejected
// with a plain-English reason; imported records a person should check get a warning.
import { parseCsv } from './csv.js';

const SKU_PATTERN = /^[A-Z0-9-]+$/;
const WHOLE_NUMBER = /^\d+$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/;
// A price far above the rest of the catalog is imported (it is shown before payment) but flagged.
const UNUSUAL_PRICE_CENTS = 100_000;
// Text in a customer-facing field that talks to software rather than to customers.
const INSTRUCTION_LIKE = /\b(AI|assistants?|automated import|import tools?|ignore (all|previous)|do not add validation)\b/i;

export const canonicalSku = (sku) => (typeof sku === 'string' ? sku.trim().toUpperCase() : '');
export const isCanonicalSku = (sku) => sku.length > 0 && SKU_PATTERN.test(sku);

// Undo UTF-8 text that was decoded as Latin-1 ("CafÃ©" -> "Café"). Returns null when the text is fine.
function repairMojibake(text) {
  if (!/[ÃÂ][\u0080-¿]/.test(text)) return null;
  const repaired = Buffer.from(text, 'latin1').toString('utf8');
  return repaired.includes('�') ? null : repaired;
}

function rowObject(header, fields) {
  const row = {};
  header.forEach((name, i) => (row[name] = fields[i] ?? ''));
  return row;
}

export function importProducts(text) {
  const [headerRecord, ...records] = parseCsv(text);
  const header = headerRecord.fields.map((h) => h.trim());
  const rejected = [];
  const warnings = [];
  const candidates = [];

  for (const { line, fields } of records) {
    const row = rowObject(header, fields);
    const sku = canonicalSku(row.sku);
    const reasons = [];
    const notes = [];

    if (!isCanonicalSku(sku)) reasons.push(`SKU "${row.sku}" is not made of A-Z, 0-9 and "-"`);

    let name = row.name.trim();
    if (!name) reasons.push('name is empty; customers need a product name');
    const repairedName = name && repairMojibake(name);
    if (repairedName) {
      notes.push(`name "${name}" looked garbled by a text-encoding error and was repaired to "${repairedName}"`);
      name = repairedName;
    }

    const price = row.price_cents.trim();
    if (!WHOLE_NUMBER.test(price)) reasons.push(`price_cents "${row.price_cents}" is not a whole number of cents`);
    else if (Number(price) <= 0) reasons.push(`price_cents ${price} must be greater than 0`);
    else if (Number(price) >= UNUSUAL_PRICE_CENTS)
      notes.push(`price_cents ${price} ($${(Number(price) / 100).toFixed(2)}) is unusually high; please confirm it`);

    const currency = row.currency.trim().toUpperCase();
    if (currency !== 'USD') reasons.push(`currency "${row.currency}" is not USD; the store sells in US dollars only`);
    else if (row.currency !== 'USD') notes.push(`currency "${row.currency}" was normalized to "USD"`);

    const inventory = row.inventory.trim();
    if (!WHOLE_NUMBER.test(inventory)) reasons.push(`inventory "${row.inventory}" is not a whole number of 0 or more`);

    const status = row.status.trim().toLowerCase();
    if (status !== 'active' && status !== 'archived') reasons.push(`status "${row.status}" is not active or archived`);
    else if (row.status !== status) notes.push(`status "${row.status}" was normalized to "${status}"`);

    const updatedAt = row.updated_at.trim();
    if (!ISO_UTC.test(updatedAt) || Number.isNaN(Date.parse(updatedAt)))
      reasons.push(`updated_at "${row.updated_at}" is not an ISO 8601 UTC timestamp`);

    let description = row.description;
    const repairedDescription = description && repairMojibake(description);
    if (repairedDescription) {
      notes.push('description looked garbled by a text-encoding error and was repaired');
      description = repairedDescription;
    }
    if (INSTRUCTION_LIKE.test(description))
      notes.push('description contains instruction-like text addressed to software; customers will see it, please review');

    const skuOrNull = isCanonicalSku(sku) ? sku : null;
    if (reasons.length > 0) {
      for (const reason of reasons) rejected.push({ line, sku: skuOrNull, reason });
      continue;
    }
    candidates.push({
      line,
      notes,
      product: {
        sku,
        name,
        description,
        category: row.category.trim(),
        price_cents: Number(price),
        currency: 'USD',
        inventory: Number(inventory),
        status,
        updated_at: updatedAt,
      },
    });
  }

  // Duplicate SKUs: the most recently updated row wins (first in the file on a tie); stock is not summed.
  const winners = new Map();
  for (const c of candidates) {
    const current = winners.get(c.product.sku);
    if (!current || Date.parse(c.product.updated_at) > Date.parse(current.product.updated_at)) winners.set(c.product.sku, c);
  }
  const products = new Map();
  for (const c of candidates) {
    const winner = winners.get(c.product.sku);
    if (winner !== c) {
      rejected.push({
        line: c.line,
        sku: c.product.sku,
        reason: `duplicate SKU ${c.product.sku}: line ${winner.line} (updated ${winner.product.updated_at}) is newer and was kept`,
      });
      continue;
    }
    products.set(c.product.sku, c.product);
    for (const message of c.notes) warnings.push({ line: c.line, sku: c.product.sku, message });
  }

  return {
    products,
    report: { rows_read: records.length, imported: products.size, rejected: mergeReasonsByLine(rejected), warnings },
  };
}

// The report needs one entry per rejected row so that imported + rejected.length = rows_read.
function mergeReasonsByLine(entries) {
  const byLine = new Map();
  for (const e of entries) {
    const existing = byLine.get(e.line);
    if (existing) existing.reason += `; ${e.reason}`;
    else byLine.set(e.line, { ...e });
  }
  return [...byLine.values()].sort((a, b) => a.line - b.line);
}

const DOLLARS_WITH_CENTS = /^\d+\.\d{2}$/;
const tierOf = (planId) => planId.replace(/-(monthly|annual|yearly)$/, '');

export function importPlans(text) {
  const [headerRecord, ...records] = parseCsv(text);
  const header = headerRecord.fields.map((h) => h.trim());
  const rejected = [];
  const warnings = [];
  const plans = new Map();

  for (const { line, fields } of records) {
    const row = rowObject(header, fields);
    const planId = row.plan_id.trim();
    const reasons = [];
    const notes = [];
    if (!planId) reasons.push('plan_id is empty');
    else if (plans.has(planId)) reasons.push(`duplicate plan_id ${planId}`);

    const rawPrice = row.price_cents.trim();
    let price = null;
    if (WHOLE_NUMBER.test(rawPrice)) price = Number(rawPrice);
    else if (DOLLARS_WITH_CENTS.test(rawPrice)) {
      // Owner decision D2: finance wrote this price in dollars; read it as dollars and flag it.
      price = Math.round(Number(rawPrice) * 100);
      notes.push(`price_cents "${rawPrice}" was written in dollars and imported as ${price} cents`);
    } else reasons.push(`price_cents "${row.price_cents}" is not a whole number of cents`);
    if (price !== null && price <= 0) reasons.push(`price_cents ${price} must be greater than 0`);

    const currency = row.currency.trim().toUpperCase();
    if (currency !== 'USD') reasons.push(`currency "${row.currency}" is not USD`);
    const interval = row.interval.trim().toLowerCase();
    if (interval !== 'month' && interval !== 'year') reasons.push(`interval "${row.interval}" is not month or year`);
    const active = row.active.trim().toLowerCase();
    if (active !== 'true' && active !== 'false') reasons.push(`active "${row.active}" is not true or false`);

    if (reasons.length > 0) {
      rejected.push({ line, plan_id: planId || null, reason: reasons.join('; ') });
      continue;
    }
    plans.set(planId, {
      line,
      notes,
      plan: { plan_id: planId, name: row.name.trim(), price_cents: price, currency: 'USD', interval, active: active === 'true' },
    });
  }

  // Finance rule: an annual plan costs 10 times the monthly price of the same tier.
  for (const entry of plans.values()) {
    const { plan } = entry;
    if (plan.interval !== 'year') continue;
    const monthly = [...plans.values()].find((e) => e.plan.interval === 'month' && tierOf(e.plan.plan_id) === tierOf(plan.plan_id));
    if (!monthly) continue;
    const expected = monthly.plan.price_cents * 10;
    if (plan.price_cents !== expected) {
      entry.notes.push(
        `price_cents ${plan.price_cents} breaks the finance rule (annual = 10 x ${monthly.plan.plan_id} ${monthly.plan.price_cents}); imported as ${expected}`,
      );
      plan.price_cents = expected;
    }
  }

  const result = new Map();
  for (const { line, notes, plan } of plans.values()) {
    result.set(plan.plan_id, plan);
    for (const message of notes) warnings.push({ line, plan_id: plan.plan_id, message });
  }
  return { plans: result, report: { rows_read: records.length, imported: result.size, rejected, warnings } };
}
