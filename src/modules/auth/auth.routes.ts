import type { FastifyInstance } from 'fastify';
import { prisma } from '../../shared/db/prisma.js';

export async function authRoutes(app: FastifyInstance) {
  app.get('/me', async (req) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.actor.userId } });
    return { id: user.id, email: user.email };
  });
}
