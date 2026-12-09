// Level 3 (SPEC 7): plan the migration of the old store's customers and payment events.
// Pure: the same files give the same plan and report, so running the migration twice changes nothing.
import { parseCsv } from './csv.js';
import { signatureProblem } from './signature.js';
import { canonicalEmail, foldSubscriptionStatus, isEmail } from './store.js';

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/;
// Old-store status words in the new vocabulary, to spot customers the payments disagree with.
const LEGACY_STATUS = { active: 'active', canceled: 'canceled', none: 'none', past_due: 'payment_failed' };

function readCustomers(text, plans) {
  const [headerRecord, ...records] = parseCsv(text);
  const header = headerRecord.fields.map((h) => h.trim());
  const rejected = [];
  const warnings = [];
  const candidates = [];
  for (const { line, fields } of records) {
    const row = Object.fromEntries(header.map((h, i) => [h, fields[i] ?? '']));
    const customer_id = row.customer_id.trim();
    const email = canonicalEmail(row.email);
    if (!isEmail(email)) {
      rejected.push({ line, customer_id, reason: `email "${row.email}" is not a valid email address` });
      continue;
    }
    const createdAt = row.created_at.trim();
    const created = ISO_UTC.test(createdAt) ? Date.parse(createdAt) : null;
    if (created === null)
      warnings.push({ line, customer_id, message: `created_at "${row.created_at}" is not an ISO 8601 UTC timestamp and was left out` });
    const legacyPlan = row.legacy_plan_id.trim();
    if (legacyPlan && !plans.has(legacyPlan))
      warnings.push({ line, customer_id, message: `legacy_plan_id "${legacyPlan}" is not a known plan; the plan comes from the payment events` });
    candidates.push({ line, created, legacyStatus: row.legacy_subscription_status.trim().toLowerCase(), customer: { customer_id, email, full_name: row.full_name.trim() } });
  }
  // One customer per email: the most recently created row wins (first in the file on a tie).
  const winners = new Map();
  for (const c of candidates) {
    const current = winners.get(c.customer.email);
    if (!current || (c.created ?? -Infinity) > (current.created ?? -Infinity)) winners.set(c.customer.email, c);
  }
  for (const c of candidates) {
    const winner = winners.get(c.customer.email);
    if (winner !== c)
      rejected.push({
        line: c.line,
        customer_id: c.customer.customer_id,
        reason: `duplicate of ${winner.customer.customer_id} (line ${winner.line}, same email ${c.customer.email}, created later); that row was kept`,
      });
  }
  rejected.sort((a, b) => a.line - b.line);
  return { rows_read: records.length, customers: winners, rejected, warnings };
}

function readDeliveries(text, { customers, plans, secret }) {
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  const skipped = [];
  const eventsByCustomer = new Map();
  const firstDelivery = new Map(); // event id -> delivery id
  let applied = 0;
  for (const [index, line] of lines.entries()) {
    let delivery;
    try {
      delivery = JSON.parse(line);
    } catch {
      skipped.push({ delivery_id: `line ${index + 1}`, reason: 'delivery is not valid JSON' });
      continue;
    }
    const delivery_id = delivery.delivery_id;
    const skip = (reason) => skipped.push({ delivery_id, reason });
    if (typeof delivery.body !== 'string') {
      skip('delivery has no raw body');
      continue;
    }
    const problem = signatureProblem(delivery.body, delivery.headers?.['x-legacy-signature'], secret, { toleranceSec: null });
    if (problem) {
      skip(`bad signature: ${problem}; the body may have been altered`);
      continue;
    }
    let evt;
    try {
      evt = JSON.parse(delivery.body);
    } catch {
      skip('signed body is not valid JSON');
      continue;
    }
    if (firstDelivery.has(evt.id)) {
      skip(`duplicate delivery of event ${evt.id}, first delivered as ${firstDelivery.get(evt.id)}`);
      continue;
    }
    firstDelivery.set(evt.id, delivery_id);
    const email = canonicalEmail(evt.data?.customer_email);
    const customer = customers.get(email);
    if (!customer) {
      skip(`unknown customer ${email}: not in customers.csv`);
      continue;
    }
    const plan = plans.get(evt.data.plan_id);
    if (!plan) {
      skip(`unknown plan ${evt.data.plan_id}`);
      continue;
    }
    if (!['payment.succeeded', 'payment.failed', 'payment.refunded'].includes(evt.type)) {
      skip(`event type ${evt.type} is not handled`);
      continue;
    }
    const { amount_cents, currency } = evt.data;
    if (evt.type === 'payment.succeeded' && (amount_cents !== plan.price_cents || currency !== plan.currency)) {
      skip(`amount/currency mismatch: charged ${amount_cents} ${currency}, plan ${plan.plan_id} costs ${plan.price_cents} ${plan.currency}`);
      continue;
    }
    applied += 1;
    const list = eventsByCustomer.get(email) ?? [];
    list.push({ id: evt.id, type: evt.type, created: evt.created, data: evt.data, arrival: index });
    eventsByCustomer.set(email, list);
  }
  return { deliveries_read: lines.length, applied, skipped, eventsByCustomer };
}

export function planLegacyMigration({ customersCsv, eventsJsonl, plans, secret }) {
  const c = readCustomers(customersCsv, plans);
  const customers = new Map([...c.customers].map(([email, w]) => [email, w.customer]));
  const e = readDeliveries(eventsJsonl, { customers, plans, secret });

  // One stable legacy subscription per customer, on the plan of its latest event.
  const subscriptions = [];
  for (const [email, events] of e.eventsByCustomer) {
    const latest = [...events].sort((a, b) => b.created - a.created || b.arrival - a.arrival)[0];
    const plan = plans.get(latest.data.plan_id);
    const terms = { amount_cents: plan.price_cents, currency: plan.currency };
    subscriptions.push({
      subscription_id: `sub_legacy_${customers.get(email).customer_id}`,
      customer_email: email,
      plan_id: plan.plan_id,
      ...terms,
      events,
      status: foldSubscriptionStatus(events, terms),
    });
  }

  const statusByEmail = new Map(subscriptions.map((s) => [s.customer_email, s.status]));
  const needs_review = [];
  for (const [email, { customer, legacyStatus }] of c.customers) {
    const migrated = statusByEmail.get(email) ?? 'none';
    const expected = LEGACY_STATUS[legacyStatus] ?? legacyStatus;
    if (migrated === expected) continue;
    needs_review.push({
      customer_id: customer.customer_id,
      email,
      legacy_status: legacyStatus,
      migrated_status: migrated,
      reason:
        migrated === 'none'
          ? `the old store says ${legacyStatus}, but no validly signed payment matching the plan price was found`
          : `the old store says ${legacyStatus}, but the signed payment events end ${migrated}`,
    });
  }

  return {
    customers,
    subscriptions,
    report: {
      customers: { rows_read: c.rows_read, imported: customers.size, rejected: c.rejected, warnings: c.warnings, needs_review },
      events: { deliveries_read: e.deliveries_read, applied: e.applied, skipped: e.skipped },
    },
  };
}
