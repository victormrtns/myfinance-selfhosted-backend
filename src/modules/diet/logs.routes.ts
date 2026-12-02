import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createLogSchema, updateLogSchema, settingsSchema, monthQuery, historyQuery, mealEnum, day } from './logs.schema.js';
import { todayLocal } from '../../shared/dates.js';
import * as svc from './logs.service.js';

const idParam = z.object({ id: z.string().uuid() });

export async function logRoutes(app: FastifyInstance) {
  app.get('/diet/days/:date', async (req) => svc.getDay(req.actor.userId, z.object({ date: day }).parse(req.params).date));
  app.post('/diet/logs', async (req, reply) => reply.code(201).send(await svc.createLog(req.actor.userId, createLogSchema.parse(req.body))));
  app.patch('/diet/logs/:id', async (req) => svc.updateLog(req.actor.userId, idParam.parse(req.params).id, updateLogSchema.parse(req.body)));
  app.delete('/diet/logs/:id', async (req, reply) => {
    await svc.deleteLog(req.actor.userId, idParam.parse(req.params).id);
    return reply.code(204).send();
  });
  app.post('/diet/days/:date/meals/:meal/repeat-yesterday', async (req, reply) => {
    const p = z.object({ date: day, meal: mealEnum }).parse(req.params);
    return reply.code(201).send(await svc.repeatYesterday(req.actor.userId, p.date, p.meal));
  });
  app.get('/diet/streak', async (req) => svc.getStreak(req.actor.userId, monthQuery.parse(req.query).month));
  app.get('/diet/history', async (req) => {
    const q = historyQuery.parse(req.query);
    return svc.getHistory(req.actor.userId, q.date ?? todayLocal(), q.weeks);
  });
  app.get('/diet/settings', async (req) => ({ marginPct: await svc.getMargin(req.actor.userId) }));
  app.put('/diet/settings', async (req) => svc.setMargin(req.actor.userId, settingsSchema.parse(req.body).marginPct));
}
