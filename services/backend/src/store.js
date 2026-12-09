// In-memory store and the business rules of SPEC 3: catalog, orders, subscriptions.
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

export function createStore({ products, plans }) {
  const sellable = (sku) => {
    const product = products.get(canonicalSku(sku));
    return product && product.status === 'active' ? product : null;
  };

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
    listPlans: () => [...plans.values()].filter((p) => p.active).map(publicPlan),
  };
}
