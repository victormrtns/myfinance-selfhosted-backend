import type { FastifyInstance } from 'fastify';
import { createGoalSchema, entryParam, entrySchema, idParam, settingsSchema, updateGoalSchema } from './goals.schema.js';
import * as svc from './goals.service.js';

export async function goalRoutes(app: FastifyInstance) {
  app.get('/goals', async (req) => svc.listGoals(req.actor.userId));
  app.post('/goals', async (req, reply) => reply.code(201).send(await svc.createGoal(req.actor.userId, createGoalSchema.parse(req.body))));
  app.patch('/goals/:id', async (req) => svc.updateGoal(req.actor.userId, idParam.parse(req.params).id, updateGoalSchema.parse(req.body)));
  app.delete('/goals/:id', async (req, reply) => {
    await svc.deleteGoal(req.actor.userId, idParam.parse(req.params).id);
    return reply.code(204).send();
  });
  app.get('/goals/:id/entries', async (req) => svc.listEntries(req.actor.userId, idParam.parse(req.params).id));
  app.post('/goals/:id/entries', async (req, reply) =>
    reply.code(201).send(await svc.addEntry(req.actor.userId, idParam.parse(req.params).id, entrySchema.parse(req.body))));
  app.delete('/goals/:id/entries/:entryId', async (req, reply) => {
    const p = entryParam.parse(req.params);
    await svc.deleteEntry(req.actor.userId, p.id, p.entryId);
    return reply.code(204).send();
  });
  app.get('/settings', async (req) => svc.getSettings(req.actor.userId));
  app.put('/settings', async (req) => svc.setSettings(req.actor.userId, settingsSchema.parse(req.body).spainDate));
}
