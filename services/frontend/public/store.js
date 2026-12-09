// Shared browser code: configuration, API calls, the cart, notices and the page header.
const config = window.STORE_CONFIG ?? { backendUrl: 'http://localhost:4000', paymentUrl: 'http://localhost:4242' };

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function request(base, label, method, path, body) {
  let res;
  try {
    res = await fetch(base + path, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, `Can't reach the ${label} at ${base}. Check that it is running, then try again.`);
  }
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  if (!res.ok) {
    throw new ApiError(res.status, json?.error?.message ?? `The ${label} answered ${res.status}.`);
  }
  return json;
}

export const backend = (method, path, body) => request(config.backendUrl, 'store backend', method, path, body);

/**
 * Confirm a payment straight at the payment service. This is the only call that carries the card number,
 * and it never goes to the backend.
 */
export const confirmPayment = (payment, cardNumber) =>
  request(config.paymentUrl, 'payment service', 'POST', `/payments/${encodeURIComponent(payment.id)}/confirm`, {
    client_secret: payment.client_secret,
    card_number: cardNumber,
  });

// ---- Cart: { [sku]: quantity } in localStorage ----
const CART_KEY = 'pinecone-cart';

export function readCart() {
  try {
    const cart = JSON.parse(localStorage.getItem(CART_KEY) ?? '{}');
    return cart && typeof cart === 'object' ? cart : {};
  } catch {
    return {};
  }
}

export function writeCart(cart) {
  localStorage.setItem(CART_KEY, JSON.stringify(cart));
  renderCartCount();
}

export const cartCount = (cart = readCart()) => Object.values(cart).reduce((sum, n) => sum + n, 0);

function renderCartCount() {
  const badge = document.querySelector('[data-cart-count]');
  if (badge) badge.textContent = String(cartCount());
}

// ---- Small DOM helpers ----
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

/** Show an error with a retry button in place of content that could not load. */
export function showLoadError(container, err, retry) {
  container.replaceChildren(
    el('div', { class: 'notice notice-error', role: 'alert' },
      el('p', { class: 'notice-title' }, 'Something went wrong'),
      el('p', {}, err.message),
      retry ? el('button', { type: 'button', class: 'button button-secondary', onclick: retry }, 'Try again') : null,
    ),
  );
}

export function setMessage(container, kind, title, detail) {
  container.replaceChildren(
    el('div', { class: `notice notice-${kind}`, role: kind === 'error' ? 'alert' : 'status' },
      el('p', { class: 'notice-title' }, title),
      detail ? el('p', {}, detail) : null,
    ),
  );
}

// ---- Header ----
const NAV = [
  ['/', 'Shop'],
  ['/subscribe', 'Membership'],
  ['/admin', 'Admin'],
];

export function renderHeader() {
  const here = location.pathname;
  const header = document.getElementById('site-header');
  header.replaceChildren(
    el('div', { class: 'header-inner' },
      el('a', { class: 'brand', href: '/' }, el('span', { class: 'brand-mark', 'aria-hidden': 'true' }, '▲'), 'Pinecone Supply Co.'),
      el('nav', { 'aria-label': 'Main' },
        NAV.map(([href, label]) => el('a', { href, 'aria-current': href === here ? 'page' : null }, label)),
        el('a', { href: '/checkout', class: 'cart-link', 'aria-current': here === '/checkout' ? 'page' : null },
          'Cart ', el('span', { class: 'cart-count', 'data-cart-count': true }, String(cartCount()))),
      ),
    ),
  );
}

renderHeader();
window.addEventListener('storage', renderCartCount);
