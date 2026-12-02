// QA-01: boots the API for the frontend's Playwright run (`npm run e2e` there).
// Fresh `recta_e2e` database on the same server as .env's DATABASE_URL, fake login (`Bearer e2e`).
import 'dotenv/config';
import { execSync } from 'node:child_process';
import pg from 'pg';

const DB = 'recta_e2e';
const url = new URL(process.env.DATABASE_URL ?? '');
url.pathname = `/${DB}`;
const admin = new URL(url);
admin.pathname = '/postgres';

const adminClient = new pg.Client({ connectionString: admin.toString() });
await adminClient.connect();
const exists = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [DB]);
if (!exists.rowCount) await adminClient.query(`CREATE DATABASE ${DB}`);
await adminClient.end();

const env = {
  ...process.env,
  DATABASE_URL: url.toString(),
  NODE_ENV: 'development',
  E2E_FAKE_AUTH: '1',
  PORT: process.env.E2E_API_PORT ?? '3210',
  ALLOWED_ORIGINS: process.env.E2E_WEB_ORIGIN ?? 'http://localhost:5174',
};
execSync('npx prisma migrate deploy', { stdio: 'inherit', env });

// Empty every table of THIS database only (url.pathname is hard-set to recta_e2e above).
const db = new pg.Client({ connectionString: env.DATABASE_URL });
await db.connect();
const { rows } = await db.query<{ tablename: string }>(
  "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'",
);
if (rows.length) await db.query(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
await db.end();
execSync('npx tsx src/scripts/seed-taco.ts', { stdio: 'inherit', env });

Object.assign(process.env, env);
await import('../index.js');
