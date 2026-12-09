import { createPaymentApp } from './app.js';

const env = process.env;
const port = Number(env.PORT ?? 4242);

const app = createPaymentApp({
  apiKey: env.PAYMENT_API_KEY ?? 'sk_test_pinecone_local',
});

const server = app.server();
server.listen(port, () => console.log(`payment-service listening on http://localhost:${port}`));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
