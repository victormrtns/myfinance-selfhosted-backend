import type { FastifyInstance } from 'fastify';
import { summary as btcSummary } from '../btc/btc.service.js';
import { fxOverview } from '../reserves/reserves.service.js';
import { portfolioSummary } from './portfolio.js';

export async function portfolioRoutes(app: FastifyInstance) {
  app.get('/portfolio/summary', async (req) => {
    const [btc, fx] = await Promise.all([btcSummary(req.actor.userId), fxOverview(req.actor.userId)]);
    return portfolioSummary(btc, fx);
  });
}
