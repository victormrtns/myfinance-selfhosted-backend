import type { FastifyInstance } from 'fastify';
import { monthParam, monthQuery, putBudgetSchema } from './budget.schema.js';
import * as svc from './budget.service.js';

export async function budgetRoutes(app: FastifyInstance) {
  app.get('/budget', async (req) => svc.getBudget(req.actor.userId, monthQuery.parse(req.query).month));
  app.put('/budget/:month', async (req) => svc.putBudget(req.actor.userId, monthParam.parse(req.params).month, putBudgetSchema.parse(req.body)));
}
