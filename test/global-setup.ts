import { execSync } from 'node:child_process';

export default function setup() {
  const url = process.env.TEST_DATABASE_URL ?? 'postgresql://recta:recta@localhost:5432/recta_test';
  execSync('npx prisma migrate deploy', { stdio: 'inherit', env: { ...process.env, DATABASE_URL: url } });
  execSync('npx tsx src/scripts/seed-taco.ts', { stdio: 'inherit', env: { ...process.env, DATABASE_URL: url } });
}
