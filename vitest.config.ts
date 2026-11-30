import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./test/global-setup.ts'],
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://recta:recta@localhost:5432/recta_test',
      AUTH_ALLOWED_EMAILS: 'owner@example.com',
      ALLOWED_ORIGINS: 'http://localhost:5173',
    },
  },
});
