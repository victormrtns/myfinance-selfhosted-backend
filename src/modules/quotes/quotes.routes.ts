import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PAIRS, getQuotes } from './quotes.service.js';

const querySchema = z.object({
  pairs: z.string().default(PAIRS.join(','))
    .transform((s) => [...new Set(s.split(',').map((p) => p.trim().toUpperCase()).filter(Boolean))])
    .pipe(z.array(z.enum(PAIRS)).min(1)),
});

export async function quoteRoutes(app: FastifyInstance) {
  app.get('/quotes', async (req) => getQuotes(querySchema.parse(req.query).pairs));
}
