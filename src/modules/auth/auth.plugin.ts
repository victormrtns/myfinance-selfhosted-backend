import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { prisma } from '../../shared/db/prisma.js';
import { env } from '../../shared/config/env.js';
import { AppError, UnauthorizedError } from '../../shared/errors/index.js';
import { BOT_PREFIX, hashToken } from './tokens.js';

export type VerifyIdToken = (token: string) => Promise<{ uid: string; email?: string }>;

declare module 'fastify' {
  interface FastifyRequest {
    actor: { kind: 'USER' | 'BOT'; userId: string };
  }
  interface FastifyContextConfig {
    allowBot?: boolean;
    public?: boolean;
  }
}

// uid:email → userId. The user row only needs writing once per warm instance, not on every request.
// ponytail: unbounded, fine for a single-user allowlist; an LRU if the allowlist ever grows large.
const knownUsers = new Map<string, string>();
/** For tests that delete users between cases. */
export const clearKnownUsers = () => knownUsers.clear();

const bearer = (req: FastifyRequest): string | null => {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
};

export const authPlugin = fp(async (app: FastifyInstance, opts: { verifyIdToken: VerifyIdToken }) => {
  app.decorateRequest('actor', null as unknown as FastifyRequest['actor']);

  app.addHook('onRequest', async (req) => {
    const config = req.routeOptions.config;
    if (config?.public || req.method === 'OPTIONS' || req.is404) return; // 404s fall through to the not-found handler

    const token = bearer(req);
    if (!token) throw new UnauthorizedError('Bearer token required');

    if (token.startsWith(BOT_PREFIX)) {
      const row = await prisma.automationToken.findUnique({ where: { hash: hashToken(token) } });
      if (!row || row.revokedAt) throw new UnauthorizedError('Invalid automation token');
      if (!config?.allowBot) throw new AppError('Automation token not allowed here', 403, 'BOT_FORBIDDEN');
      await prisma.automationToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } });
      req.actor = { kind: 'BOT', userId: row.userId };
      return;
    }

    let decoded: { uid: string; email?: string };
    try {
      decoded = await opts.verifyIdToken(token);
    } catch {
      throw new AppError('Invalid or expired token', 401, 'INVALID_TOKEN');
    }
    const email = decoded.email?.toLowerCase();
    if (!email || !env.AUTH_ALLOWED_EMAILS.includes(email)) {
      throw new AppError('This e-mail is not allowed', 403, 'FORBIDDEN_EMAIL');
    }
    const cacheKey = `${decoded.uid}:${email}`;
    const cached = knownUsers.get(cacheKey);
    if (cached) {
      req.actor = { kind: 'USER', userId: cached };
      return;
    }
    const upsert = () => prisma.user.upsert({
      where: { email },
      update: { firebaseUid: decoded.uid },
      create: { email, firebaseUid: decoded.uid },
    });
    // Parallel first requests race on the unique e-mail; the loser retries as an update.
    const user = await upsert().catch((e: { code?: string }) => { if (e.code === 'P2002') return upsert(); throw e; });
    knownUsers.set(cacheKey, user.id);
    req.actor = { kind: 'USER', userId: user.id };
  });
});
