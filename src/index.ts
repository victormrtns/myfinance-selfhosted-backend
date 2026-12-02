import 'dotenv/config';
import { buildApp } from './app.js';
import { env } from './shared/config/env.js';
import { disconnectDatabase } from './shared/db/prisma.js';

const app = await buildApp();
await app.listen({ port: Number(process.env.PORT) || env.PORT, host: '0.0.0.0' });

const shutdown = async () => {
  await app.close();
  await disconnectDatabase();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
