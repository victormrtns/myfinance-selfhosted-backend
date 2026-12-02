import type { FastifyInstance } from 'fastify';
import { createSessionSchema, idParam, progressQuery, rangeSchema, summaryQuery, updateSessionSchema } from './training.schema.js';
import * as svc from './training.service.js';

export async function trainingRoutes(app: FastifyInstance) {
  app.get('/training', async (req) => svc.listSessions(req.actor.userId, rangeSchema.parse(req.query)));
  app.post('/training', async (req, reply) => {
    const { created, session } = await svc.upsertSession(req.actor.userId, createSessionSchema.parse(req.body));
    return reply.code(created ? 201 : 200).send(session);
  });
  app.patch('/training/:id', async (req) =>
    svc.updateSession(req.actor.userId, idParam.parse(req.params).id, updateSessionSchema.parse(req.body)));
  app.delete('/training/:id', async (req, reply) => {
    await svc.deleteSession(req.actor.userId, idParam.parse(req.params).id);
    return reply.code(204).send();
  });
  app.get('/training/progress', async (req) => {
    const q = progressQuery.parse(req.query);
    return svc.progress(req.actor.userId, q.date, q.weeks);
  });
  app.get('/training/summary', async (req) => svc.summary(req.actor.userId, summaryQuery.parse(req.query).date));
}
