import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createCategorySchema, listCategoriesQuery, updateCategorySchema } from './categories.schema.js';
import * as svc from './categories.service.js';

const idParam = z.object({ id: z.string().uuid() });

export async function categoryRoutes(app: FastifyInstance) {
  app.get('/categories', async (req) => svc.listCategories(req.actor.userId, listCategoriesQuery.parse(req.query).kind));
  app.post('/categories', async (req, reply) => reply.code(201).send(await svc.createCategory(req.actor.userId, createCategorySchema.parse(req.body))));
  app.patch('/categories/:id', async (req) => svc.updateCategory(req.actor.userId, idParam.parse(req.params).id, updateCategorySchema.parse(req.body)));
}
