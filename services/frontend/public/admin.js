import { backend, el, setMessage, showLoadError } from './store.js';
import { dollarsToCents, formatPrice, wholeNumber } from './format.js';

const addForm = document.getElementById('add-form');
const addResult = document.getElementById('add-result');
const restockForm = document.getElementById('restock-form');
const restockResult = document.getElementById('restock-result');
const skuList = document.getElementById('sku-list');
const reportBox = document.getElementById('report');

async function loadSkus() {
  try {
    const products = await backend('GET', '/products');
    skuList.replaceChildren(...products.map((p) => el('option', { value: p.sku }, p.name)));
  } catch {
    // The restock form still works with a typed SKU; the report panel shows the connection error.
  }
}

addForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const f = addForm.elements;
  const price = dollarsToCents(f.price.value);
  const inventory = wholeNumber(f.inventory.value);
  if (!f.sku.value.trim() || !f.name.value.trim()) return setMessage(addResult, 'error', 'SKU and name are required.');
  if (!price) return setMessage(addResult, 'error', 'Enter a price above zero, such as 18.00.');
  if (inventory === null) return setMessage(addResult, 'error', 'Enter the stock as a whole number, 0 or more.');

  const body = { sku: f.sku.value.trim(), name: f.name.value.trim(), price_cents: price, currency: 'USD', inventory };
  if (f.description.value.trim()) body.description = f.description.value.trim();
  if (f.category.value.trim()) body.category = f.category.value.trim();
  try {
    const product = await backend('POST', '/products', body);
    setMessage(addResult, 'success', `Added ${product.sku}`,
      `${product.name}, ${formatPrice(product.price_cents)}, ${product.inventory} in stock. It now shows in the shop.`);
    addForm.reset();
    loadSkus();
  } catch (err) {
    setMessage(addResult, 'error', err.status === 409 ? 'That SKU already exists' : 'Could not add the product', err.message);
  }
});

restockForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const sku = restockForm.elements.sku.value.trim();
  const quantity = wholeNumber(restockForm.elements.quantity.value);
  if (!sku) return setMessage(restockResult, 'error', 'Enter a SKU.');
  if (!quantity) return setMessage(restockResult, 'error', 'Enter how many units to add, 1 or more.');
  try {
    const product = await backend('POST', `/products/${encodeURIComponent(sku)}/restock`, { quantity });
    setMessage(restockResult, 'success', `Restocked ${product.sku}`, `${product.inventory} in stock now.`);
    restockForm.reset();
  } catch (err) {
    setMessage(restockResult, 'error', err.status === 404 ? 'No product with that SKU' : 'Could not restock', err.message);
  }
});

// ---- Import report ----

/** Entries follow the agreed shape; anything else is shown as JSON so nothing is hidden. */
function entryRows(entries, idKey, textKey) {
  return entries.map((entry) => {
    const known = entry && typeof entry === 'object' && textKey in entry;
    if (!known) return el('tr', {}, el('td', { colspan: '3' }, el('pre', {}, JSON.stringify(entry, null, 2))));
    return el('tr', {},
      el('td', { class: 'line num' }, entry.line ?? '—'),
      el('td', { class: 'id' }, entry[idKey] ?? '—'),
      el('td', {}, String(entry[textKey])),
    );
  });
}

function entryTable(title, entries, idKey, idLabel, textKey, textLabel) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return [el('h3', {}, title), el('p', { class: 'empty' }, 'None.')];
  }
  return [
    el('h3', {}, `${title} (${entries.length})`),
    el('table', {},
      el('thead', {}, el('tr', {}, el('th', {}, 'Line'), el('th', {}, idLabel), el('th', {}, textLabel))),
      el('tbody', {}, entryRows(entries, idKey, textKey)),
    ),
  ];
}

function reportSection(title, section, idKey, idLabel) {
  if (!section || typeof section !== 'object') {
    return el('div', { class: 'report-section' }, el('h3', {}, title), el('pre', {}, JSON.stringify(section, null, 2)));
  }
  const rejected = Array.isArray(section.rejected) ? section.rejected : [];
  return el('div', { class: 'report-section' },
    el('h3', { style: 'margin-top:0' }, title),
    el('dl', { class: 'summary' },
      el('div', {}, el('dt', {}, 'Rows read'), el('dd', { class: 'num' }, section.rows_read ?? '—')),
      el('div', {}, el('dt', {}, 'Imported'), el('dd', { class: 'num' }, section.imported ?? '—')),
      el('div', {}, el('dt', {}, 'Rejected'), el('dd', { class: 'num' }, rejected.length)),
      el('div', {}, el('dt', {}, 'Warnings'), el('dd', { class: 'num' }, Array.isArray(section.warnings) ? section.warnings.length : 0)),
    ),
    entryTable('Rejected rows', section.rejected, idKey, idLabel, 'reason', 'Reason'),
    entryTable('Warnings', section.warnings, idKey, idLabel, 'message', 'Message'),
  );
}

async function loadReport() {
  reportBox.setAttribute('aria-busy', 'true');
  try {
    const report = await backend('GET', '/admin/import-report');
    reportBox.replaceChildren(
      reportSection('Products (products.csv)', report.products, 'sku', 'SKU'),
      reportSection('Plans (plans.csv)', report.plans, 'plan_id', 'Plan'),
    );
  } catch (err) {
    showLoadError(reportBox, err, loadReport);
  } finally {
    reportBox.removeAttribute('aria-busy');
  }
}

document.getElementById('reload-report').addEventListener('click', loadReport);
loadSkus();
loadReport();
