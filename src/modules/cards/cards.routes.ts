import type { FastifyInstance } from 'fastify';
import { cardParam, createCardSchema, invoiceParam, invoicesQuery, paymentSchema, updateCardSchema } from './cards.schema.js';
import * as svc from './cards.service.js';

export async function cardRoutes(app: FastifyInstance) {
  app.get('/cards', async (req) => svc.listCards(req.actor.userId));
  app.post('/cards', async (req, reply) => reply.code(201).send(await svc.createCard(req.actor.userId, createCardSchema.parse(req.body))));
  app.patch('/cards/:id', async (req) => svc.updateCard(req.actor.userId, cardParam.parse(req.params).id, updateCardSchema.parse(req.body)));
  app.delete('/cards/:id', async (req, reply) => {
    await svc.deleteCard(req.actor.userId, cardParam.parse(req.params).id);
    return reply.code(204).send();
  });
  app.get('/cards/:id/invoices', async (req) => svc.listInvoices(req.actor.userId, cardParam.parse(req.params).id, invoicesQuery.parse(req.query)));
  app.get('/cards/:id/invoices/:month', async (req) => {
    const p = invoiceParam.parse(req.params);
    return svc.getInvoice(req.actor.userId, p.id, p.month);
  });
  // Undo a payment with DELETE /transactions/:id (it is a single CARD_PAYMENT row).
  app.post('/cards/:id/invoices/:month/payments', async (req, reply) => {
    const p = invoiceParam.parse(req.params);
    return reply.code(201).send(await svc.payInvoice(req.actor.userId, p.id, p.month, paymentSchema.parse(req.body)));
  });
  app.get('/debts', async (req) => svc.debts(req.actor.userId));
}
