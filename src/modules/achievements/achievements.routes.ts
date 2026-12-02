import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import * as svc from './achievements.service.js';

const seenSchema = z.object({ codes: z.array(z.string().min(1).max(80)).min(1).max(100) });

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const MODULES = /^\/(reserves|transactions|btc|training|diet|body|goals|settings|budget|cards|contributions)(\/|$)/;
/** A write never waits longer than this for its medals; the next GET /achievements catches up. */
const HOOK_MS = 3000;

/**
 * When the medals are evaluated (A-01):
 *  1. after every successful write of the modules above, in `onSend`, i.e. inside the request and before the reply
 *     leaves. Vercel freezes the function once the response ends, so nothing may be left for `onResponse` or later.
 *     It reads only the database (cached quote, no network), is capped at HOOK_MS, and an error only gets logged:
 *     the write has already committed and its response is never changed;
 *  2. on GET /achievements (may refresh quotes from the network, capped) and GET /achievements/unseen (cache only),
 *     which also covers medals that depend on the calendar or the quote rather than on a write.
 * Must be called on the root instance, before the route plugins.
 */
export function achievementHooks(app: FastifyInstance) {
  app.addHook('onSend', async (req, reply, payload) => {
    if (!WRITES.has(req.method) || reply.statusCode >= 400 || !req.actor || !MODULES.test(req.routeOptions.url ?? '')) return payload;
    const work = svc.evaluateAfterWrite(req.actor.userId).catch((err) => req.log.error({ err }, 'achievements: evaluation failed'));
    await Promise.race([work, new Promise((r) => setTimeout(r, HOOK_MS).unref())]);
    return payload;
  });
}

export async function achievementRoutes(app: FastifyInstance) {
  app.get('/achievements', async (req) => svc.listAchievements(req.actor.userId, { fresh: true }));
  app.get('/achievements/unseen', async (req) => svc.listUnseen(req.actor.userId));
  app.post('/achievements/seen', async (req) => svc.markSeen(req.actor.userId, seenSchema.parse(req.body).codes));
}
