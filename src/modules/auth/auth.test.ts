import { describe, it, expect, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { buildTestApp, authHeader, resetDb, botHeader } from '../../../test/helpers.js';
import { prisma } from '../../shared/db/prisma.js';
import { generateToken, hashToken } from './tokens.js';
import { buildApp } from '../../app.js';

const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);

describe('auth', () => {
  it('health is public', async () => {
    const r = await app.inject({ method: 'GET', url: '/health' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ status: 'ok', apiVersion: '2027.1' });
  });

  it('framework errors keep their status (415) in the error envelope', async () => {
    const r = await app.inject({ method: 'POST', url: '/body/check-ins', headers: { ...authHeader(), 'content-type': 'application/xml' }, payload: '<x/>' });
    expect(r.statusCode).toBe(415);
    expect(r.json().success).toBe(false);
  });

  it('unknown route is 404, not 401', async () => {
    expect((await app.inject({ method: 'GET', url: '/nope' })).statusCode).toBe(404);
  });

  it('CORS preflight passes without a token', async () => {
    const r = await app.inject({ method: 'OPTIONS', url: '/me',
      headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'GET' } });
    expect(r.statusCode).toBe(204);
    expect(r.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });

  it('401 without token', async () => {
    const r = await app.inject({ method: 'GET', url: '/me' });
    expect(r.statusCode).toBe(401);
  });

  it('allowed e-mail gets its user, created on first call', async () => {
    const r = await app.inject({ method: 'GET', url: '/me', headers: authHeader() });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ email: 'owner@example.com' });
    expect(await prisma.user.count()).toBe(1);
  });

  it('403 for an e-mail outside the allowlist', async () => {
    const r = await app.inject({ method: 'GET', url: '/me', headers: authHeader('intruder@example.com') });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.code).toBe('FORBIDDEN_EMAIL');
  });

  it('bot token is refused outside routes with allowBot', async () => {
    await app.inject({ method: 'GET', url: '/me', headers: authHeader() });
    const user = await prisma.user.findFirstOrThrow();
    const raw = generateToken();
    await prisma.automationToken.create({ data: { userId: user.id, label: 'claude', hash: hashToken(raw) } });
    const r = await app.inject({ method: 'GET', url: '/me', headers: botHeader(raw) });
    expect(r.statusCode).toBe(403);
  });

  it('revoked bot token is unauthorized', async () => {
    await app.inject({ method: 'GET', url: '/me', headers: authHeader() });
    const user = await prisma.user.findFirstOrThrow();
    const raw = generateToken();
    await prisma.automationToken.create({ data: { userId: user.id, label: 'x', hash: hashToken(raw), revokedAt: new Date() } });
    const r = await app.inject({ method: 'GET', url: '/me', headers: botHeader(raw) });
    expect(r.statusCode).toBe(401);
  });
});

describe('E2E_FAKE_AUTH (QA-01)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('outside production, Bearer e2e is the allowed user and other tokens are refused', async () => {
    vi.stubEnv('E2E_FAKE_AUTH', '1');
    const e2e = await buildApp();
    try {
      const r = await e2e.inject({ method: 'GET', url: '/me', headers: botHeader('e2e') });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ email: 'owner@example.com' });
      expect((await e2e.inject({ method: 'GET', url: '/me', headers: authHeader() })).statusCode).toBe(401);
    } finally {
      await e2e.close();
    }
  });

  it('production refuses to boot with the flag on', async () => {
    vi.stubEnv('E2E_FAKE_AUTH', '1');
    vi.stubEnv('NODE_ENV', 'production');
    await expect(buildApp()).rejects.toThrow(/not allowed in production/);
  });

  it('without the flag, Bearer e2e is just an invalid token', async () => {
    const r = await app.inject({ method: 'GET', url: '/me', headers: botHeader('e2e') });
    expect(r.statusCode).toBe(401);
  });
});
