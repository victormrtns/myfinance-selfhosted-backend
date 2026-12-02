import type { Task, Sprint, TaskComment, Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { AppError, BadRequestError, NotFoundError } from '../../shared/errors/index.js';
import { fromDbDate, toDbDate } from '../../shared/dates.js';
import { generateToken, hashToken } from '../auth/tokens.js';
import type { z } from 'zod';
import type { createTaskSchema, updateTaskSchema, createSprintSchema, updateSprintSchema } from './board.schema.js';

type Actor = { kind: 'USER' | 'BOT'; userId: string };

export const toTaskDto = (t: Task & { _count?: { comments: number } }) => ({
  id: t.id, code: t.code, title: t.title, description: t.description, epic: t.epic,
  difficulty: t.difficulty, priority: t.priority, status: t.status, order: t.order, sprintId: t.sprintId,
  acceptance: t.acceptance as { text: string; done: boolean }[],
  commentCount: t._count?.comments ?? 0, updatedAt: t.updatedAt.toISOString(),
});
export const toSprintDto = (s: Sprint) => ({
  id: s.id, number: s.number, name: s.name, goal: s.goal,
  startDate: fromDbDate(s.startDate), endDate: fromDbDate(s.endDate), status: s.status,
});
const toCommentDto = (c: TaskComment) => ({ id: c.id, author: c.author, body: c.body, createdAt: c.createdAt.toISOString() });

const withCount = { _count: { select: { comments: true } } } as const;

export async function listTasks(sprintId?: string) {
  const rows = await prisma.task.findMany({ where: sprintId ? { sprintId } : {}, orderBy: [{ status: 'asc' }, { order: 'asc' }], include: withCount });
  return rows.map(toTaskDto);
}

export async function getTask(id: string) {
  const t = await prisma.task.findUnique({ where: { id }, include: { ...withCount, comments: { orderBy: { createdAt: 'asc' } } } });
  if (!t) throw new NotFoundError('Task');
  return { ...toTaskDto(t), comments: t.comments.map(toCommentDto) };
}

const assertCanSet = (actor: Actor, status?: string) => {
  if (actor.kind === 'BOT' && status === 'DONE') {
    throw new AppError('Only the user can move a task to Feito', 403, 'BOT_CANNOT_FINISH');
  }
};

export async function createTask(actor: Actor, input: z.infer<typeof createTaskSchema>) {
  assertCanSet(actor, input.status);
  const last = await prisma.task.findFirst({ where: { status: input.status }, orderBy: { order: 'desc' } });
  const t = await prisma.task.create({
    data: { ...input, order: input.order ?? (last?.order ?? 0) + 1, acceptance: input.acceptance as Prisma.InputJsonValue },
    include: withCount,
  });
  return toTaskDto(t);
}

export async function updateTask(actor: Actor, id: string, input: z.infer<typeof updateTaskSchema>) {
  assertCanSet(actor, input.status);
  if (!(await prisma.task.findUnique({ where: { id } }))) throw new NotFoundError('Task');
  const { acceptance, ...rest } = input;
  const t = await prisma.task.update({
    where: { id },
    data: { ...rest, ...(acceptance && { acceptance: acceptance as Prisma.InputJsonValue }) },
    include: withCount,
  });
  return toTaskDto(t);
}

export async function deleteTask(actor: Actor, id: string) {
  if (actor.kind === 'BOT') throw new AppError('Only the user can delete tasks', 403, 'BOT_FORBIDDEN');
  const { count } = await prisma.task.deleteMany({ where: { id } });
  if (!count) throw new NotFoundError('Task');
}

export async function addComment(actor: Actor, taskId: string, body: string) {
  if (!(await prisma.task.findUnique({ where: { id: taskId } }))) throw new NotFoundError('Task');
  return toCommentDto(await prisma.taskComment.create({ data: { taskId, body, author: actor.kind === 'BOT' ? 'CLAUDE' : 'USER' } }));
}

export async function listSprints() {
  return (await prisma.sprint.findMany({ orderBy: { number: 'asc' } })).map(toSprintDto);
}

export async function createSprint(input: z.infer<typeof createSprintSchema>) {
  return toSprintDto(await prisma.sprint.create({
    data: { ...input, startDate: toDbDate(input.startDate), endDate: toDbDate(input.endDate) },
  }));
}

async function sprintOr404(tx: Prisma.TransactionClient, id: string) {
  const s = await tx.sprint.findUnique({ where: { id } });
  if (!s) throw new NotFoundError('Sprint');
  return s;
}

export async function updateSprint(id: string, input: z.infer<typeof updateSprintSchema>) {
  const s = toSprintDto(await sprintOr404(prisma, id));
  if ((input.startDate ?? s.startDate) > (input.endDate ?? s.endDate)) throw new BadRequestError('endDate antes de startDate');
  const { startDate, endDate, ...rest } = input;
  return toSprintDto(await prisma.sprint.update({
    where: { id },
    data: { ...rest, ...(startDate && { startDate: toDbDate(startDate) }), ...(endDate && { endDate: toDbDate(endDate) }) },
  }));
}

export async function startSprint(id: string) {
  return prisma.$transaction(async (tx) => {
    const s = await sprintOr404(tx, id);
    if (s.status !== 'PLANNED') throw new AppError('Só uma sprint planejada pode ser iniciada', 409, 'SPRINT_NOT_PLANNED');
    if (await tx.sprint.count({ where: { status: 'ACTIVE' } })) throw new AppError('Já existe uma sprint ativa', 409, 'SPRINT_ALREADY_ACTIVE');
    return toSprintDto(await tx.sprint.update({ where: { id }, data: { status: 'ACTIVE' } }));
  }, { isolationLevel: 'Serializable' });
}

export async function closeSprint(id: string) {
  return prisma.$transaction(async (tx) => {
    const s = await sprintOr404(tx, id);
    if (s.status !== 'ACTIVE') throw new AppError('Só a sprint ativa pode ser encerrada', 409, 'SPRINT_NOT_ACTIVE');
    // REVIEW cards stay linked to the closed sprint (awaiting review); only unfinished work goes back.
    const { count } = await tx.task.updateMany({ where: { sprintId: id, status: { in: ['TODO', 'DOING', 'BACKLOG'] } }, data: { sprintId: null, status: 'BACKLOG' } });
    const inReview = await tx.task.count({ where: { sprintId: id, status: 'REVIEW' } });
    return { ...toSprintDto(await tx.sprint.update({ where: { id }, data: { status: 'DONE' } })), carriedOver: count, inReview };
  });
}

export async function sprintHistory() {
  const rows = await prisma.sprint.findMany({
    where: { status: 'DONE' }, orderBy: { number: 'desc' },
    include: { tasks: { where: { status: 'DONE' }, orderBy: { order: 'asc' } } },
  });
  return rows.map(({ tasks, ...s }) => ({
    sprint: toSprintDto(s),
    delivered: {
      FACIL: tasks.filter((t) => t.difficulty === 'FACIL').length,
      MEDIO: tasks.filter((t) => t.difficulty === 'MEDIO').length,
      DIFICIL: tasks.filter((t) => t.difficulty === 'DIFICIL').length,
      total: tasks.length,
    },
    tasks: tasks.map((t) => ({ id: t.id, code: t.code, title: t.title, difficulty: t.difficulty })),
  }));
}

export async function listTokens(userId: string) {
  const rows = await prisma.automationToken.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } });
  return rows.map(({ id, label, createdAt, lastUsedAt, revokedAt }) => ({ id, label, createdAt, lastUsedAt, revokedAt }));
}

export async function createToken(userId: string, label: string) {
  const token = generateToken();
  const row = await prisma.automationToken.create({ data: { userId, label, hash: hashToken(token) } });
  return { id: row.id, label: row.label, token };
}

export async function revokeToken(userId: string, id: string) {
  const { count } = await prisma.automationToken.updateMany({ where: { id, userId, revokedAt: null }, data: { revokedAt: new Date() } });
  if (!count) throw new NotFoundError('Token');
}
