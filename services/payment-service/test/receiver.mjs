// Test fixtures: a webhook receiver that records every delivery, and the shared test secrets.
import { createServer } from 'node:http';

export const API_KEY = 'sk_unit';
export const SECRET = 'whsec_unit';
export const FRONTEND = 'http://localhost:3000';

export const listen = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

export const parseSignature = (header) => Object.fromEntries(header.split(',').map((part) => part.split('=')));

/** A webhook receiver that records each delivery and answers with respond(n), n counting from 1. */
export async function startReceiver(t, respond = () => 200) {
  const deliveries = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      deliveries.push({ raw: Buffer.concat(chunks).toString('utf8'), signature: req.headers['x-payment-signature'] });
      const status = respond(deliveries.length);
      if (status === 'hang') return;
      res.writeHead(status).end();
    });
  });
  const base = await listen(server);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `${base}/webhooks/payments`, deliveries };
}

