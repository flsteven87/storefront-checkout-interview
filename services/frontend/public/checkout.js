import { backend, confirmPayment, el, readCart, setMessage, showLoadError, writeCart } from './store.js';
import { formatPrice, isCardNumber, isEmail } from './format.js';
import { payForOrder } from './flows.js';

const cartBox = document.getElementById('cart');
const form = document.getElementById('checkout-form');
const payButton = document.getElementById('pay-button');
const result = document.getElementById('result');

const REASONS = {
  card_declined: 'The card was declined.',
  insufficient_funds: 'The card has insufficient funds.',
};

let products = new Map();

/** Cart lines joined with the catalog; prices shown here are display only, the backend sets the charge. */
function cartLines() {
  return Object.entries(readCart())
    .filter(([, quantity]) => quantity > 0)
    .map(([sku, quantity]) => ({ sku, quantity, product: products.get(sku) }));
}

function setQuantity(sku, quantity) {
  const cart = readCart();
  if (quantity > 0) cart[sku] = quantity;
  else delete cart[sku];
  writeCart(cart);
  renderCart();
}

function renderCart() {
  const lines = cartLines();
  if (lines.length === 0) {
    cartBox.replaceChildren(el('p', { class: 'empty' }, 'Your cart is empty. ', el('a', { href: '/' }, 'Browse the shop')));
    payButton.disabled = true;
    return;
  }
  payButton.disabled = false;
  let total = 0;
  const items = lines.map(({ sku, quantity, product }) => {
    if (product) total += product.price_cents * quantity;
    return el('li', { class: 'cart-line' },
      el('div', {},
        el('div', { class: 'card-title' }, product?.name ?? sku),
        product
          ? el('div', { class: 'stock' }, `${formatPrice(product.price_cents)} each`)
          : el('div', { class: 'stock stock-out' }, 'No longer for sale'),
      ),
      el('input', {
        type: 'number', min: '1', max: product ? String(product.inventory) : null, value: String(quantity),
        'aria-label': `Quantity of ${product?.name ?? sku}`,
        onchange: (e) => setQuantity(sku, Math.max(0, Math.floor(Number(e.target.value) || 0))),
      }),
      el('span', { class: 'price' }, product ? formatPrice(product.price_cents * quantity) : '—'),
      el('button', { type: 'button', class: 'button button-quiet', onclick: () => setQuantity(sku, 0) }, 'Remove'),
    );
  });
  cartBox.replaceChildren(
    el('ul', { class: 'cart-lines' }, items),
    el('div', { class: 'cart-total' }, el('span', {}, 'Total'), el('span', { class: 'price' }, formatPrice(total))),
  );
}

async function loadCart() {
  try {
    const list = await backend('GET', '/products');
    products = new Map(list.map((p) => [p.sku, p]));
    renderCart();
  } catch (err) {
    payButton.disabled = true;
    showLoadError(cartBox, err, loadCart);
  }
}

function showStatus(order) {
  result.replaceChildren(
    el('p', {}, 'Order ', el('code', {}, order.order_id), ' ', el('span', { class: `badge badge-${order.status}` }, order.status.replace('_', ' '))),
  );
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const email = form.email.value.trim();
  const card = form.card.value.trim();
  if (!isEmail(email)) return setMessage(result, 'error', 'Enter a valid email address.');
  if (!isCardNumber(card)) return setMessage(result, 'error', 'Enter a 16-digit card number.');
  const items = cartLines().map(({ sku, quantity }) => ({ sku, quantity }));
  if (items.length === 0) return setMessage(result, 'error', 'Your cart is empty.');

  payButton.disabled = true;
  payButton.textContent = 'Paying…';
  try {
    const { order: final, confirmation } = await payForOrder({ backend, confirmPayment },
      { email, items, card, onStatus: showStatus });
    form.card.value = '';

    if (final.status === 'paid') {
      writeCart({});
      renderCart();
      result.append(el('div', { class: 'notice notice-success', role: 'status' },
        el('p', { class: 'notice-title' }, 'Payment received'),
        el('p', {}, `Thanks! ${formatPrice(final.amount_cents)} was charged to the card ending ${confirmation.card_last4}. A receipt goes to ${final.customer_email}.`),
      ));
    } else if (final.status === 'payment_failed') {
      result.append(el('div', { class: 'notice notice-error', role: 'alert' },
        el('p', { class: 'notice-title' }, 'Payment declined'),
        el('p', {}, `${REASONS[confirmation.failure_reason] ?? 'The payment did not go through.'} Your cart is still here; try another card.`),
      ));
    } else {
      result.append(el('div', { class: 'notice notice-info', role: 'status' },
        el('p', { class: 'notice-title' }, 'Still waiting for the payment result'),
        el('p', {}, `Order ${final.order_id} has not been settled yet. Check back in a minute before trying again.`),
      ));
    }
  } catch (err) {
    setMessage(result, 'error', 'Checkout did not complete', err.message);
  } finally {
    payButton.textContent = 'Pay';
    payButton.disabled = cartLines().length === 0;
    loadCart();
  }
});

loadCart();
