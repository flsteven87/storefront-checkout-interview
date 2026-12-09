// In-memory store and the business rules of SPEC 3: catalog, orders, subscriptions.
import { canonicalSku } from './catalog.js';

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
    listPlans: () => [...plans.values()].filter((p) => p.active).map(publicPlan),
  };
}
