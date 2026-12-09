import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardDigits, dollarsToCents, formatPrice, isCardNumber, isEmail, wholeNumber } from '../public/format.js';

test('prices are formatted from integer cents as US dollars', () => {
  assert.equal(formatPrice(2400), '$24.00');
  assert.equal(formatPrice(5), '$0.05');
  assert.equal(formatPrice(249900), '$2,499.00');
});

test('card numbers allow spaces and must be 16 digits', () => {
  assert.equal(cardDigits('4242 4242 4242 4242'), '4242424242424242');
  assert.ok(isCardNumber('4242 4242 4242 4242'));
  assert.ok(isCardNumber('4000000000000077'));
  for (const bad of ['1234', '4242 4242 4242 424', '4242-4242-4242-4242', '4242 4242 4242 42a2', '']) {
    assert.ok(!isCardNumber(bad), bad);
  }
});

test('email addresses need a local part, an @ and a domain with a dot', () => {
  assert.ok(isEmail('sam@example.com'));
  for (const bad of ['sam', 'sam@', '@example.com', 'sam@example', 'sam @example.com']) assert.ok(!isEmail(bad), bad);
});

test('admin prices in dollars become exact integer cents', () => {
  assert.equal(dollarsToCents('18'), 1800);
  assert.equal(dollarsToCents('18.5'), 1850);
  assert.equal(dollarsToCents('$0.29'), 29, 'no floating-point drift (0.29 * 100 = 28.999…)');
  assert.equal(dollarsToCents('19.99'), 1999);
  for (const bad of ['', 'abc', '18.555', '-5', '1e3', '18,00']) assert.equal(dollarsToCents(bad), null, bad);
});

test('stock and quantities are whole numbers', () => {
  assert.equal(wholeNumber('25'), 25);
  assert.equal(wholeNumber(' 0 '), 0);
  for (const bad of ['', '2.5', '-1', 'ten']) assert.equal(wholeNumber(bad), null, bad);
});
