// In-memory store and the business rules of SPEC 3: catalog, orders, subscriptions.
import { randomBytes } from 'node:crypto';
import { canonicalSku, isCanonicalSku } from './catalog.js';

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const publicProduct = ({ sku, name, description, category, price_cents, currency, inventory }) => ({
  sku,
  name,
  description,
  category,
  price_cents,
  currency,
  inventory,
});
const publicPlan = ({ plan_id, name, price_cents, currency, interval }) => ({ plan_id, name, price_cents, currency, interval });

const isPositiveInt = (n) => Number.isInteger(n) && n > 0;
const badRequest = (message) => new HttpError(400, 'invalid_request', message);
const optionalText = (value, field) => {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw badRequest(`${field} must be a string`);
  return value;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const canonicalEmail = (email) => (typeof email === 'string' ? email.trim().toLowerCase() : '');
export const isEmail = (email) => EMAIL.test(email);
const newId = (prefix) => `${prefix}_${randomBytes(8).toString('hex')}`;

function requireEmail(value) {
  const email = canonicalEmail(value);
  if (!isEmail(email)) throw badRequest('customer_email must be a valid email address');
  return email;
}

const publicOrder = (order, withSecret) => ({
  order_id: order.order_id,
  status: order.status,
  customer_email: order.customer_email,
  items: order.items.map(({ sku, quantity, unit_price_cents }) => ({ sku, quantity, unit_price_cents })),
  amount_cents: order.amount_cents,
  currency: order.currency,
  payment: withSecret ? { ...order.payment } : { id: order.payment.id },
});

// A subscription's status is the fold of its own unique events in `created` order (arrival order on a tie).
export function foldSubscriptionStatus(events, { amount_cents, currency }) {
  let status = 'pending';
  const ordered = [...events].sort((a, b) => a.created - b.created || a.arrival - b.arrival);
  for (const evt of ordered) {
    if (evt.type === 'payment.succeeded') {
      if (evt.data.amount_cents === amount_cents && evt.data.currency === currency) status = 'active';
    } else if (evt.type === 'payment.failed') {
      if (status !== 'active') status = 'payment_failed';
    } else if (evt.type === 'payment.refunded') status = 'canceled';
  }
  return status;
}

const publicSubscription = (sub, withSecret) => ({
  subscription_id: sub.subscription_id,
  status: sub.status,
  customer_email: sub.customer_email,
  plan_id: sub.plan_id,
  amount_cents: sub.amount_cents,
  currency: sub.currency,
  ...(sub.payment ? { payment: withSecret ? { ...sub.payment } : { id: sub.payment.id } } : {}),
});

export function createStore({ products, plans, gateway }) {
  const sellable = (sku) => {
    const product = products.get(canonicalSku(sku));
    return product && product.status === 'active' ? product : null;
  };
  // Units held by orders that are not paid yet (D7). `inventory` itself drops only when an order is paid.
  const reserved = new Map();
  const available = (product) => product.inventory - (reserved.get(product.sku) ?? 0);
  const changeReservation = (items, delta) => {
    for (const { sku, quantity } of items) reserved.set(sku, (reserved.get(sku) ?? 0) + delta * quantity);
  };
  const orders = new Map();
  // Event ids that have taken effect; each takes effect at most once.
  const processedEvents = new Set();
  let arrivals = 0;
  const subscriptions = new Map();
  const customers = new Map(); // migrated old-store customers by email
  let subscriptionSeq = 0; // creation order, for "most recent"
  const subscriptionsOf = (email) => [...subscriptions.values()].filter((s) => s.customer_email === email);
  const latestSubscription = (email) => subscriptionsOf(email).sort((a, b) => b.seq - a.seq)[0] ?? null;

  function addSubscriptionEvent(sub, evt) {
    sub.events.push({ ...evt, arrival: ++arrivals });
    sub.status = foldSubscriptionStatus(sub.events, sub);
  }

  function applyOrderEvent(order, evt) {
    if (order.status !== 'pending_payment') return 'order is already settled'; // D10: paid and payment_failed are terminal
    const { amount_cents, currency } = evt.data;
    if (evt.type === 'payment.succeeded') {
      if (amount_cents !== order.amount_cents || currency !== order.currency)
        return `amount ${amount_cents} ${currency} does not match the order's ${order.amount_cents} ${order.currency}`;
      changeReservation(order.items, -1);
      for (const { product, quantity } of order.items) product.inventory -= quantity;
      order.status = 'paid';
    } else if (evt.type === 'payment.failed') {
      changeReservation(order.items, -1);
      order.status = 'payment_failed';
    } else return `event type ${evt.type} does not apply to orders`;
    return null;
  }
  // payment.id -> what it pays for. Webhook events are correlated through this map only.
  const paymentOwners = new Map();

  async function createPayment(request, idempotencyKey) {
    try {
      const payment = await gateway.createPayment(request, idempotencyKey);
      if (typeof payment?.id !== 'string' || typeof payment.client_secret !== 'string') throw new Error('payment response without id');
      return { id: payment.id, client_secret: payment.client_secret };
    } catch (err) {
      console.error(`[backend] creating a payment failed: ${err.message}`);
      throw new HttpError(502, 'payment_service_unavailable', 'The payment service could not create the payment; please try again');
    }
  }

  return {
    listProducts: () => [...products.values()].filter((p) => p.status === 'active').map(publicProduct),
    getProduct(sku) {
      const product = sellable(sku);
      if (!product) throw new HttpError(404, 'product_not_found', `No product for sale under SKU ${sku}`);
      return publicProduct(product);
    },
    addProduct(body) {
      const sku = canonicalSku(body.sku);
      if (!isCanonicalSku(sku)) throw badRequest('sku is required and may contain only A-Z, 0-9 and "-"');
      if (typeof body.name !== 'string' || !body.name.trim()) throw badRequest('name is required');
      if (!isPositiveInt(body.price_cents)) throw badRequest('price_cents must be a JSON integer greater than 0');
      if (body.currency !== 'USD') throw badRequest('currency must be USD');
      if (!Number.isInteger(body.inventory) || body.inventory < 0) throw badRequest('inventory must be a JSON integer of 0 or more');
      const product = {
        sku,
        name: body.name.trim(),
        description: optionalText(body.description, 'description'),
        category: optionalText(body.category, 'category'),
        price_cents: body.price_cents,
        currency: 'USD',
        inventory: body.inventory,
        status: 'active',
        updated_at: new Date().toISOString(),
      };
      if (products.has(sku)) throw new HttpError(409, 'sku_exists', `A product with SKU ${sku} already exists`);
      products.set(sku, product);
      return publicProduct(product);
    },
    restock(sku, body) {
      if (!isPositiveInt(body.quantity)) throw badRequest('quantity must be a JSON integer greater than 0');
      const product = products.get(canonicalSku(sku));
      if (!product) throw new HttpError(404, 'product_not_found', `No product with SKU ${sku}`);
      product.inventory += body.quantity;
      product.updated_at = new Date().toISOString();
      return publicProduct(product);
    },
    async createOrder(body) {
      const customer_email = requireEmail(body.customer_email);
      if (!Array.isArray(body.items) || body.items.length === 0) throw badRequest('items must be a non-empty list');
      const quantities = new Map();
      for (const item of body.items) {
        if (typeof item !== 'object' || item === null || typeof item.sku !== 'string') throw badRequest('every item needs a sku');
        if (!isPositiveInt(item.quantity)) throw badRequest('every item quantity must be a JSON integer greater than 0');
        const sku = canonicalSku(item.sku);
        quantities.set(sku, (quantities.get(sku) ?? 0) + item.quantity);
      }
      const items = [];
      for (const [sku, quantity] of quantities) {
        const product = sellable(sku);
        if (!product) throw new HttpError(404, 'product_not_found', `No product for sale under SKU ${sku}`);
        items.push({ sku: product.sku, quantity, unit_price_cents: product.price_cents, product });
      }
      for (const { product, quantity } of items) {
        if (quantity > available(product))
          throw new HttpError(409, 'insufficient_inventory', `Only ${Math.max(available(product), 0)} left of ${product.sku}`);
      }
      // Check and reserve with no await in between, so concurrent orders cannot both take the last unit.
      changeReservation(items, +1);
      const order = {
        order_id: newId('ord'),
        status: 'pending_payment',
        customer_email,
        items,
        amount_cents: items.reduce((sum, i) => sum + i.quantity * i.unit_price_cents, 0),
        currency: 'USD',
      };
      try {
        order.payment = await createPayment(
          { amount_cents: order.amount_cents, currency: 'USD', description: `Order ${order.order_id}`, metadata: { order_id: order.order_id } },
          `order-${order.order_id}`,
        );
      } catch (err) {
        changeReservation(items, -1);
        throw err;
      }
      orders.set(order.order_id, order);
      paymentOwners.set(order.payment.id, { kind: 'order', id: order.order_id });
      return publicOrder(order, true);
    },
    getOrder(orderId) {
      const order = orders.get(orderId);
      if (!order) throw new HttpError(404, 'order_not_found', `No order ${orderId}`);
      return publicOrder(order, false);
    },
    // Applies one validly signed event. Synchronous from the duplicate check to the state change, so two
    // concurrent deliveries of one event cannot both take effect.
    receiveEvent(evt) {
      if (processedEvents.has(evt.id)) return { outcome: 'duplicate' };
      processedEvents.add(evt.id);
      const owner = paymentOwners.get(evt.data.payment_id);
      if (!owner) return { outcome: 'ignored', reason: `unknown payment ${evt.data.payment_id}` };
      let problem = null;
      if (owner.kind === 'order') problem = applyOrderEvent(orders.get(owner.id), evt);
      else addSubscriptionEvent(subscriptions.get(owner.id), evt);
      return problem ? { outcome: 'ignored', reason: problem } : { outcome: 'applied' };
    },
    async createSubscription(body) {
      const customer_email = requireEmail(body.customer_email);
      if (typeof body.plan_id !== 'string' || !body.plan_id.trim()) throw badRequest('plan_id is required');
      const plan = plans.get(body.plan_id.trim());
      if (!plan || !plan.active) throw new HttpError(404, 'plan_not_found', `No plan for sale with id ${body.plan_id}`);
      if (subscriptionsOf(customer_email).some((s) => s.status === 'active'))
        throw new HttpError(409, 'already_subscribed', `${customer_email} already has an active subscription`);
      const sub = {
        subscription_id: newId('sub'),
        status: 'pending',
        customer_email,
        plan_id: plan.plan_id,
        amount_cents: plan.price_cents,
        currency: plan.currency,
        events: [],
      };
      sub.payment = await createPayment(
        { amount_cents: sub.amount_cents, currency: sub.currency, description: `Subscription ${sub.subscription_id} (${plan.plan_id})`, metadata: { subscription_id: sub.subscription_id } },
        `subscription-${sub.subscription_id}`,
      );
      sub.seq = ++subscriptionSeq;
      subscriptions.set(sub.subscription_id, sub);
      paymentOwners.set(sub.payment.id, { kind: 'subscription', id: sub.subscription_id });
      return publicSubscription(sub, true);
    },
    customerSubscription(rawEmail) {
      const customer_email = canonicalEmail(rawEmail);
      const sub = latestSubscription(customer_email);
      return sub ? { customer_email, status: sub.status, plan_id: sub.plan_id } : { customer_email, status: 'none', plan_id: null };
    },
    // Upserts the migrated customers and their stable legacy subscriptions. A rerun keeps each legacy
    // subscription's place in the creation order, so it never becomes newer than a live one.
    applyLegacyMigration(migration) {
      for (const [email, customer] of migration.customers) customers.set(email, customer);
      for (const legacy of migration.subscriptions) {
        const existing = subscriptions.get(legacy.subscription_id);
        subscriptions.set(legacy.subscription_id, { ...legacy, seq: existing?.seq ?? ++subscriptionSeq });
      }
    },
    listPlans: () => [...plans.values()].filter((p) => p.active).map(publicPlan),
  };
}
