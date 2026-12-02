import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { month } from '../../shared/dates.js';
import { getMonthlyReport } from './reports.service.js';

const monthQuery = z.object({ month: month.optional() });

export async function reportRoutes(app: FastifyInstance) {
  app.get('/reports/monthly', async (req) => getMonthlyReport(req.actor.userId, monthQuery.parse(req.query).month));
}
