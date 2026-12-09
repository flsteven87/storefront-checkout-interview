import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FRONTEND } from './receiver.mjs';
import { startService } from './service.mjs';

test('the confirm preflight from the frontend origin is allowed', async (t) => {
  const svc = await startService(t);
  const res = await svc.call('OPTIONS', '/payments/pay_x/confirm', {
    headers: { origin: FRONTEND, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
  });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), FRONTEND);
  assert.match(res.headers.get('access-control-allow-methods'), /POST/);
  assert.match(res.headers.get('access-control-allow-headers'), /Content-Type/);
});

test('the confirm response itself carries the CORS header, so the browser can read it', async (t) => {
  const svc = await startService(t);
  const payment = (await svc.create()).json;
  const res = await svc.call('POST', `/payments/${payment.id}/confirm`, {
    body: { client_secret: payment.client_secret, card_number: '4242424242424242' },
    headers: { origin: FRONTEND },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), FRONTEND);
});

test('another origin gets no CORS grant', async (t) => {
  const svc = await startService(t);
  const res = await svc.call('OPTIONS', '/payments/pay_x/confirm', { headers: { origin: 'http://evil.test' } });
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});
