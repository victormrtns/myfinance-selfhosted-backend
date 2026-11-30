import type { FastifyInstance } from 'fastify';
import { createCheckInSchema, updateCheckInSchema, idParam } from './body.schema.js';
import * as svc from './body.service.js';

export async function bodyRoutes(app: FastifyInstance) {
  app.get('/body/check-ins', async (req) => svc.listCheckIns(req.actor.userId));
  app.post('/body/check-ins', async (req, reply) =>
    reply.code(201).send(await svc.createCheckIn(req.actor.userId, createCheckInSchema.parse(req.body))));
  app.patch('/body/check-ins/:id', async (req) =>
    svc.updateCheckIn(req.actor.userId, idParam.parse(req.params).id, updateCheckInSchema.parse(req.body)));
  app.delete('/body/check-ins/:id', async (req, reply) => {
    await svc.deleteCheckIn(req.actor.userId, idParam.parse(req.params).id);
    return reply.code(204).send();
  });
  app.get('/body/summary', async (req) => svc.bodySummary(req.actor.userId));
}
