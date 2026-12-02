import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import * as s from './board.schema.js';
import * as svc from './board.service.js';

const idParam = z.object({ id: z.string().uuid() });
const bot = { config: { allowBot: true } };

export async function boardRoutes(app: FastifyInstance) {
  app.get('/board/tasks', bot, async (req) => svc.listTasks(s.listQuery.parse(req.query).sprintId));
  app.get('/board/tasks/:id', bot, async (req) => svc.getTask(idParam.parse(req.params).id));
  app.post('/board/tasks', bot, async (req, reply) => reply.code(201).send(await svc.createTask(req.actor, s.createTaskSchema.parse(req.body))));
  app.patch('/board/tasks/:id', bot, async (req) => svc.updateTask(req.actor, idParam.parse(req.params).id, s.updateTaskSchema.parse(req.body)));
  app.delete('/board/tasks/:id', bot, async (req, reply) => {
    await svc.deleteTask(req.actor, idParam.parse(req.params).id);
    return reply.code(204).send();
  });
  app.post('/board/tasks/:id/comments', bot, async (req, reply) =>
    reply.code(201).send(await svc.addComment(req.actor, idParam.parse(req.params).id, s.commentSchema.parse(req.body).body)));
  app.get('/board/sprints', bot, async () => svc.listSprints());
  app.post('/board/sprints', bot, async (req, reply) => reply.code(201).send(await svc.createSprint(s.createSprintSchema.parse(req.body))));
  app.patch('/board/sprints/:id', bot, async (req) => svc.updateSprint(idParam.parse(req.params).id, s.updateSprintSchema.parse(req.body)));
  // User only (no `bot` config): the automation token cannot start or close sprints.
  app.post('/board/sprints/:id/start', async (req) => svc.startSprint(idParam.parse(req.params).id));
  app.post('/board/sprints/:id/close', async (req) => svc.closeSprint(idParam.parse(req.params).id));
  app.get('/board/history', bot, async () => svc.sprintHistory());

  app.get('/board/tokens', async (req) => svc.listTokens(req.actor.userId));
  app.post('/board/tokens', async (req, reply) => reply.code(201).send(await svc.createToken(req.actor.userId, s.tokenSchema.parse(req.body).label)));
  app.delete('/board/tokens/:id', async (req, reply) => {
    await svc.revokeToken(req.actor.userId, idParam.parse(req.params).id);
    return reply.code(204).send();
  });
}
