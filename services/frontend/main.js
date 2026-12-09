import { createFrontendServer } from './server.js';

const env = process.env;
const port = Number(env.PORT ?? 3000);

const server = createFrontendServer({
  backendUrl: env.BACKEND_URL ?? 'http://localhost:4000',
  paymentUrl: env.PAYMENT_URL ?? 'http://localhost:4242',
});
server.listen(port, () => console.log(`frontend listening on http://localhost:${port}`));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
