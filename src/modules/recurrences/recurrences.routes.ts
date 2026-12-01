import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { env } from '../../shared/config/env.js';
import { AppError, UnauthorizedError } from '../../shared/errors/index.js';
import { createRecurrenceSchema, recurrenceParam, updateRecurrenceSchema } from './recurrences.schema.js';
import * as svc from './recurrences.service.js';

const sameSecret = (got: string, want: string) => got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));

export async function recurrenceRoutes(app: FastifyInstance) {
  app.get('/recurrences', async (req) => svc.listRecurrences(req.actor.userId));
  app.post('/recurrences', async (req, reply) => reply.code(201).send(await svc.createRecurrence(req.actor.userId, createRecurrenceSchema.parse(req.body))));
  app.patch('/recurrences/:id', async (req) => svc.updateRecurrence(req.actor.userId, recurrenceParam.parse(req.params).id, updateRecurrenceSchema.parse(req.body)));
  app.delete('/recurrences/:id', async (req, reply) => {
    await svc.deleteRecurrence(req.actor.userId, recurrenceParam.parse(req.params).id);
    return reply.code(204).send();
  });

  // Vercel Cron (vercel.json), once a day: it sends "Authorization: Bearer $CRON_SECRET". Public for the user auth, checked here.
  app.get('/cron/recurrences', { config: { public: true } }, async (req) => {
    if (!env.CRON_SECRET) throw new AppError('CRON_SECRET não configurado', 503, 'CRON_DISABLED');
    if (!sameSecret(req.headers.authorization ?? '', `Bearer ${env.CRON_SECRET}`)) throw new UnauthorizedError('Invalid cron secret');
    return { posted: await svc.runDue() };
  });
}
