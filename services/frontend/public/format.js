// Pure helpers shared by the pages; no DOM, so they run under node:test too.
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

/** Integer cents to "$24.00". */
export const formatPrice = (cents) => usd.format(cents / 100);

export const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

/** SPEC 4 allows spaces in the card number; nothing else. */
export const cardDigits = (value) => value.replace(/ /g, '');
export const isCardNumber = (value) => /^\d{16}$/.test(cardDigits(value));

/** "18", "18.5", "$18.00" dollars to integer cents, without floating-point rounding. Null when malformed. */
export function dollarsToCents(text) {
  const match = /^\$?(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '0').padEnd(2, '0'));
}

/** "25" to 25; null unless the text is a whole number of 0 or more. */
export const wholeNumber = (text) => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : null);
