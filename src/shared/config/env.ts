import { z } from 'zod';

const list = (s: string | undefined) =>
  (s ?? '').split(',').map((x) => x.trim()).filter(Boolean);

const schema = z.object({
  DATABASE_URL: z.string().url(),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3000),
  AUTH_ALLOWED_EMAILS: z.string().min(3),
  ALLOWED_ORIGINS: z.string().optional(),
  FIREBASE_PROJECT_ID: z.string().optional(),
  FIREBASE_CLIENT_EMAIL: z.string().optional(),
  FIREBASE_PRIVATE_KEY: z.string().optional(),
  GOOGLE_APPLICATION_CREDENTIALS: z.string().optional(),
  WEBAUTHN_RP_ID: z.string().default('localhost'), // the frontend's hostname
  WEBAUTHN_ORIGINS: z.string().optional(), // comma-separated frontend origins; unset = ALLOWED_ORIGINS
  CRON_SECRET: z.string().optional(), // Vercel Cron bearer; unset = /cron/* answers 503
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = {
  ...parsed.data,
  AUTH_ALLOWED_EMAILS: list(parsed.data.AUTH_ALLOWED_EMAILS).map((e) => e.toLowerCase()),
  ALLOWED_ORIGINS: list(parsed.data.ALLOWED_ORIGINS),
  WEBAUTHN_ORIGINS: list(parsed.data.WEBAUTHN_ORIGINS ?? parsed.data.ALLOWED_ORIGINS ?? 'http://localhost:5173'),
};
export const isProduction = env.NODE_ENV === 'production';
export const isDevelopment = env.NODE_ENV === 'development';
