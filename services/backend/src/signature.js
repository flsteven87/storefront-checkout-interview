// Webhook signature check (SPEC 5): v1 = hex(HMAC_SHA256(secret, "<t>.<raw body>")), on the exact bytes received.
import { createHmac, timingSafeEqual } from 'node:crypto';

const DIGITS = /^\d+$/;
const HEX_SHA256 = /^[0-9a-f]{64}$/i;

// Returns null when the signature is valid, otherwise a plain-English reason. `toleranceSec` null means no time check.
export function signatureProblem(rawBody, header, secret, { nowSec = Math.floor(Date.now() / 1000), toleranceSec = 300 } = {}) {
  if (typeof header !== 'string' || header.trim() === '') return 'signature header is missing';
  let t = null;
  const candidates = [];
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq < 0) return 'signature header is malformed';
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === 't') t = value;
    else if (key === 'v1') candidates.push(value);
  }
  if (t === null || !DIGITS.test(t) || candidates.length === 0) return 'signature header is malformed';
  if (!candidates.every((v) => HEX_SHA256.test(v))) return 'signature header is malformed';

  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
  const expected = createHmac('sha256', secret).update(`${t}.`).update(body).digest();
  const matches = candidates.some((v) => timingSafeEqual(Buffer.from(v, 'hex'), expected));
  if (!matches) return 'signature does not match';
  if (toleranceSec !== null && Math.abs(nowSec - Number(t)) > toleranceSec) return `timestamp is more than ${toleranceSec} seconds from now`;
  return null;
}
