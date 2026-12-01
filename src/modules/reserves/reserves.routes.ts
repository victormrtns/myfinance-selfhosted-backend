import type { FastifyInstance } from 'fastify';
import { ensureGoals } from '../goals/goals.service.js';
import { createMoveSchema, fxBuySchema, moveParam, reserveParam } from './reserves.schema.js';
import * as svc from './reserves.service.js';

export async function reserveRoutes(app: FastifyInstance) {
  app.get('/reserves', async (req) => {
    await ensureGoals(req.actor.userId); // the Spain reserve is created with the Spain goal
    return svc.listReserves(req.actor.userId);
  });
  app.get('/reserves/summary', async (req) => svc.reservesSummary(req.actor.userId));
  app.get('/reserves/fx/summary', async (req) => svc.fxOverview(req.actor.userId));
  // Idempotent: 201 the first time, then 200 with the same reserve.
  app.post('/reserves/eur', async (req, reply) => {
    const { created, reserve } = await svc.ensureEurReserve(req.actor.userId);
    return reply.code(created ? 201 : 200).send(reserve);
  });
  app.post('/reserves/:id/fx-buy', async (req, reply) =>
    reply.code(201).send(await svc.fxBuy(req.actor.userId, reserveParam.parse(req.params).id, fxBuySchema.parse(req.body))));
  app.get('/reserves/:id/moves', async (req) => svc.listMoves(req.actor.userId, reserveParam.parse(req.params).id));
  app.post('/reserves/:id/moves', async (req, reply) =>
    reply.code(201).send(await svc.addMove(req.actor.userId, reserveParam.parse(req.params).id, createMoveSchema.parse(req.body))));
  app.delete('/reserves/:id/moves/:moveId', async (req, reply) => {
    const p = moveParam.parse(req.params);
    await svc.deleteMove(req.actor.userId, p.id, p.moveId);
    return reply.code(204).send();
  });
}
