import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createTxSchema, listTxQuery, summaryQuery, updateTxSchema } from './transactions.schema.js';
import * as svc from './transactions.service.js';
import { runDue } from '../recurrences/recurrences.service.js';

const idParam = z.object({ id: z.string().uuid() });

export async function transactionRoutes(app: FastifyInstance) {
  // The daily cron may run late: opening the app posts what is due first. A failure there never blocks the read.
  const catchUp = (req: FastifyRequest) => runDue(req.actor.userId).catch((e) => req.log.error(e, 'recurrences catch-up failed'));
  app.get('/transactions', async (req) => { await catchUp(req); return svc.listTransactions(req.actor.userId, listTxQuery.parse(req.query)); });
  app.get('/transactions/summary', async (req) => { await catchUp(req); return svc.summary(req.actor.userId, summaryQuery.parse(req.query).month); });
  app.post('/transactions', async (req, reply) => reply.code(201).send(await svc.createTransaction(req.actor.userId, createTxSchema.parse(req.body))));
  app.patch('/transactions/:id', async (req) => svc.updateTransaction(req.actor.userId, idParam.parse(req.params).id, updateTxSchema.parse(req.body)));
  app.delete('/transactions/:id', async (req, reply) => {
    await svc.deleteTransaction(req.actor.userId, idParam.parse(req.params).id);
    return reply.code(204).send();
  });
}
