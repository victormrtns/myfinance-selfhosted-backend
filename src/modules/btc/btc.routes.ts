import type { FastifyInstance } from 'fastify';
import { entrySchema, idParam } from './btc.schema.js';
import * as svc from './btc.service.js';

export async function btcRoutes(app: FastifyInstance) {
  app.get('/btc/entries', async (req) => svc.listEntries(req.actor.userId));
  app.post('/btc/entries', async (req, reply) => reply.code(201).send(await svc.addEntry(req.actor.userId, entrySchema.parse(req.body))));
  app.delete('/btc/entries/:id', async (req, reply) => {
    await svc.deleteEntry(req.actor.userId, idParam.parse(req.params).id);
    return reply.code(204).send();
  });
  app.get('/btc/summary', async (req) => svc.summary(req.actor.userId));
}
