import type { FastifyInstance } from 'fastify';
import { ensureGoals } from '../goals/goals.service.js';
import { createMoveSchema, moveParam, reserveParam } from './reserves.schema.js';
import * as svc from './reserves.service.js';

export async function reserveRoutes(app: FastifyInstance) {
  app.get('/reserves', async (req) => {
    await ensureGoals(req.actor.userId); // the Spain reserve is created with the Spain goal
    return svc.listReserves(req.actor.userId);
  });
  app.get('/reserves/:id/moves', async (req) => svc.listMoves(req.actor.userId, reserveParam.parse(req.params).id));
  app.post('/reserves/:id/moves', async (req, reply) =>
    reply.code(201).send(await svc.addMove(req.actor.userId, reserveParam.parse(req.params).id, createMoveSchema.parse(req.body))));
  app.delete('/reserves/:id/moves/:moveId', async (req, reply) => {
    const p = moveParam.parse(req.params);
    await svc.deleteMove(req.actor.userId, p.id, p.moveId);
    return reply.code(204).send();
  });
}
