import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createFoodSchema, updateFoodSchema, searchQuery } from './foods.schema.js';
import * as svc from './foods.service.js';

const idParam = z.object({ id: z.string().uuid() });

export async function foodRoutes(app: FastifyInstance) {
  app.get('/diet/foods', async (req) => {
    const { q, limit } = searchQuery.parse(req.query);
    return svc.searchFoods(req.actor.userId, q, limit);
  });
  app.post('/diet/foods', async (req, reply) =>
    reply.code(201).send(await svc.createFood(req.actor.userId, createFoodSchema.parse(req.body))));
  app.patch('/diet/foods/:id', async (req) =>
    svc.updateFood(req.actor.userId, idParam.parse(req.params).id, updateFoodSchema.parse(req.body)));
  app.delete('/diet/foods/:id', async (req, reply) => {
    await svc.deleteFood(req.actor.userId, idParam.parse(req.params).id);
    return reply.code(204).send();
  });
}
