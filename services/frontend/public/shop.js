import { backend, el, readCart, setMessage, showLoadError, writeCart } from './store.js';
import { formatPrice } from './format.js';

const catalog = document.getElementById('catalog');
const notice = document.getElementById('cart-notice');

function stockLabel(inventory) {
  if (inventory <= 0) return el('span', { class: 'stock stock-out' }, 'Sold out');
  if (inventory <= 5) return el('span', { class: 'stock stock-low' }, `Only ${inventory} left`);
  return el('span', { class: 'stock' }, `${inventory} in stock`);
}

function addToCart(product) {
  const cart = readCart();
  const inCart = cart[product.sku] ?? 0;
  if (inCart >= product.inventory) {
    setMessage(notice, 'info', `You already have all ${product.inventory} in your cart.`);
    return;
  }
  cart[product.sku] = inCart + 1;
  writeCart(cart);
  notice.replaceChildren(
    el('div', { class: 'notice notice-success', role: 'status' },
      el('p', {}, `Added ${product.name} to your cart. `, el('a', { href: '/checkout' }, 'Go to checkout')),
    ),
  );
}

function productCard(product) {
  return el('article', { class: 'card' },
    product.category ? el('span', { class: 'card-category' }, product.category) : null,
    el('h2', { class: 'card-title' }, product.name),
    el('p', { class: 'card-text' }, product.description ?? ''),
    el('div', { class: 'card-foot' },
      el('span', { class: 'price' }, formatPrice(product.price_cents)),
      stockLabel(product.inventory),
    ),
    el('button', {
      type: 'button',
      class: 'button',
      disabled: product.inventory <= 0,
      onclick: () => addToCart(product),
    }, product.inventory > 0 ? 'Add to cart' : 'Sold out'),
  );
}

async function load() {
  catalog.setAttribute('aria-busy', 'true');
  try {
    const products = await backend('GET', '/products');
    catalog.replaceChildren(
      products.length
        ? el('div', { class: 'grid' }, products.map(productCard))
        : el('p', { class: 'empty' }, 'Nothing for sale right now. Check back soon.'),
    );
  } catch (err) {
    showLoadError(catalog, err, load);
  } finally {
    catalog.removeAttribute('aria-busy');
  }
}

load();
