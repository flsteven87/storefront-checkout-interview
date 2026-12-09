import { createHmac } from 'node:crypto';

/** SPEC 5: v1 = hex(HMAC_SHA256(secret, "<t>.<raw body>")). */
export function signatureHeader(secret, rawBody, t) {
  const v1 = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Delivers webhook bodies at least once. Every attempt is signed with a fresh timestamp, so a retry that
 * reaches the backend after it was down is not rejected as stale by the 300-second window.
 */
export function createWebhookSender({
  url,
  secret,
  retries = 5,
  baseDelayMs = 1000,
  timeoutMs = 5000,
  nowSeconds = () => Math.floor(Date.now() / 1000),
  log = () => {},
}) {
  async function attempt(rawBody) {
    const signature = signatureHeader(secret, rawBody, nowSeconds());
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-payment-signature': signature },
        body: rawBody,
        signal: AbortSignal.timeout(timeoutMs),
      });
      await res.arrayBuffer().catch(() => {});
      return { ok: res.status >= 200 && res.status < 300, detail: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, detail: err.name === 'TimeoutError' ? 'timeout' : (err.cause?.code ?? err.message) };
    }
  }

  /** Resolves true once a 2xx arrives, false after the last retry fails. Never rejects. */
  async function deliver(eventId, rawBody) {
    for (let n = 0; n <= retries; n += 1) {
      if (n > 0) await sleep(baseDelayMs * 2 ** (n - 1));
      const result = await attempt(rawBody);
      log(`webhook ${eventId} attempt ${n + 1}: ${result.detail}`);
      if (result.ok) return true;
    }
    log(`webhook ${eventId} gave up after ${retries + 1} attempts`);
    return false;
  }

  return { deliver };
}
