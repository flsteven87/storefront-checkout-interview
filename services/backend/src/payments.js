// Client for the payment service (SPEC 4). The backend only creates payments; the browser confirms them.
export function paymentGateway({ baseUrl, apiKey, timeoutMs = 5000 }) {
  return {
    async createPayment(request, idempotencyKey) {
      const res = await fetch(`${baseUrl}/payments`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}`, 'idempotency-key': idempotencyKey },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status !== 201 && res.status !== 200) throw new Error(`payment service answered ${res.status}: ${await res.text()}`);
      return res.json();
    },
  };
}
