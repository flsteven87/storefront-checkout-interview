// Entry point: configuration from the environment (SPEC 1), then listen.
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createBackend } from './app.js';
import { paymentGateway } from './payments.js';

const env = process.env;
const port = Number(env.PORT ?? 4000);
const backend = createBackend({
  dataDir: env.DATA_DIR ?? fileURLToPath(new URL('../../../data/', import.meta.url)),
  gateway: paymentGateway({ baseUrl: env.PAYMENT_URL ?? 'http://localhost:4242', apiKey: env.PAYMENT_API_KEY ?? 'sk_test_pinecone_local' }),
  webhookSecret: env.PAYMENT_WEBHOOK_SECRET ?? 'whsec_test_pinecone_local',
  legacySecret: env.LEGACY_WEBHOOK_SECRET ?? 'whsec_legacy_pinecone_2025',
  frontendUrl: env.FRONTEND_URL ?? 'http://localhost:3000',
});

createServer(backend.handle).listen(port, () => console.log(`[backend] listening on http://localhost:${port}`));
