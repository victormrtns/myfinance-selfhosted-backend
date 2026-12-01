import type { TrainingSession, TrainingType } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { NotFoundError } from '../../shared/errors/index.js';
import { fromDbDate, toDbDate, todayLocal } from '../../shared/dates.js';
import { trainingSummary } from './training-summary.js';
import type { z } from 'zod';
import type { createSessionSchema, rangeSchema, updateSessionSchema } from './training.schema.js';

const toDto = (s: TrainingSession) => ({ id: s.id, date: fromDbDate(s.date), type: s.type, durationMin: s.durationMin, note: s.note });

export async function listSessions(userId: string, { from, to }: z.infer<typeof rangeSchema>) {
  const rows = await prisma.trainingSession.findMany({
    where: { userId, date: { ...(from && { gte: toDbDate(from) }), ...(to && { lte: toDbDate(to) }) } },
    orderBy: [{ date: 'desc' }, { type: 'asc' }],
  });
  return rows.map(toDto);
}

/** One tap = one session per day and type: a repeat updates only the fields it sends. */
export async function upsertSession(userId: string, input: z.infer<typeof createSessionSchema>) {
  const { date: day, type, ...fields } = input;
  const date = toDbDate(day);
  try {
    return { created: true, session: toDto(await prisma.trainingSession.create({ data: { userId, date, type, ...fields } })) };
  } catch (e) {
    // The unique key settles races: whoever loses the insert updates the winner's row.
    if ((e as { code?: string }).code !== 'P2002') throw e;
  }
  const row = await prisma.trainingSession.update({ where: { userId_date_type: { userId, date, type } }, data: fields });
  return { created: false, session: toDto(row) };
}

export async function updateSession(userId: string, id: string, input: z.infer<typeof updateSessionSchema>) {
  const { count } = await prisma.trainingSession.updateMany({
    where: { id, userId },
    data: { ...input, ...(input.date && { date: toDbDate(input.date) }) },
  });
  if (!count) throw new NotFoundError('Training session');
  return toDto(await prisma.trainingSession.findUniqueOrThrow({ where: { id } }));
}

export async function deleteSession(userId: string, id: string) {
  const { count } = await prisma.trainingSession.deleteMany({ where: { id, userId } });
  if (!count) throw new NotFoundError('Training session');
}

export async function summary(userId: string, date = todayLocal()) {
  const rows = await prisma.trainingSession.findMany({ where: { userId, date: { lte: toDbDate(date) } }, select: { date: true, type: true } });
  return trainingSummary(rows.map((r) => ({ date: fromDbDate(r.date), type: r.type })), date);
}

/** Sessions of `type` from `from` to `to` (inclusive). */
export function countSessions(userId: string, type: TrainingType, from: string, to: string) {
  return prisma.trainingSession.count({ where: { userId, type, date: { gte: toDbDate(from), lte: toDbDate(to) } } });
}
