import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createAccountSchema, updateAccountSchema } from './accounts.schema.js';
import * as svc from './accounts.service.js';

const idParam = z.object({ id: z.string().uuid() });

export async function accountRoutes(app: FastifyInstance) {
  app.get('/accounts', async (req) => svc.listAccounts(req.actor.userId));
  app.post('/accounts', async (req, reply) => reply.code(201).send(await svc.createAccount(req.actor.userId, createAccountSchema.parse(req.body))));
  app.patch('/accounts/:id', async (req) => svc.updateAccount(req.actor.userId, idParam.parse(req.params).id, updateAccountSchema.parse(req.body)));
  app.delete('/accounts/:id', async (req, reply) => {
    await svc.deleteAccount(req.actor.userId, idParam.parse(req.params).id);
    return reply.code(204).send();
  });
}
