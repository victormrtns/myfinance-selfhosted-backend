import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { month } from '../../shared/dates.js';
import { money } from '../reserves/reserves.schema.js';
import * as svc from './contributions.service.js';

const settingsSchema = z.object({ min: money.nullable() });
const summaryQuery = z.object({ month: month.optional() });

export async function contributionRoutes(app: FastifyInstance) {
  app.get('/contributions/settings', async (req) => svc.getSettings(req.actor.userId));
  app.put('/contributions/settings', async (req) => svc.setSettings(req.actor.userId, settingsSchema.parse(req.body).min));
  app.get('/contributions/summary', async (req) => svc.summary(req.actor.userId, summaryQuery.parse(req.query).month));
}
