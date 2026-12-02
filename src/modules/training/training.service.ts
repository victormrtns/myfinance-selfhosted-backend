import type { TrainingSession, TrainingType } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { NotFoundError } from '../../shared/errors/index.js';
import { addDays, fromDbDate, toDbDate, todayLocal, weekStart } from '../../shared/dates.js';
import { trainingSummary } from './training-summary.js';
import { trainingProgress, YEAR_START } from './training-progress.js';
import { loadWeightSeries } from '../body/weigh-ins.service.js';
import { factsFor, getMargin } from '../diet/logs.service.js';
import { dayStatus } from '../diet/day-status.js';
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

export async function progress(userId: string, date = todayLocal(), weeks = 12) {
  const to = toDbDate(date);
  const prevMonthStart = `${addDays(`${date.slice(0, 7)}-01`, -1).slice(0, 7)}-01`;
  const dietFrom = [addDays(weekStart(date), -7 * (weeks - 1)), prevMonthStart, YEAR_START].sort()[0];
  const [sessions, weights, fat, facts, marginPct] = await Promise.all([
    prisma.trainingSession.findMany({ where: { userId, date: { lte: to } }, select: { date: true, type: true, durationMin: true } }),
    loadWeightSeries(userId, date),
    prisma.bodyCheckIn.findMany({ where: { userId, date: { lte: to }, bodyFatPct: { not: null } }, orderBy: { date: 'asc' }, select: { date: true, bodyFatPct: true } }),
    dietFrom <= date ? factsFor(userId, dietFrom, date) : [],
    getMargin(userId),
  ]);
  const today = todayLocal();
  return trainingProgress({
    sessions: sessions.map((s) => ({ ...s, date: fromDbDate(s.date) })),
    weights,
    fat: fat.map((f) => ({ date: fromDbDate(f.date), bodyFatPct: f.bodyFatPct! })),
    diet: facts.map((f) => ({ date: f.date, status: dayStatus(f, today, marginPct) })),
  }, date, weeks);
}

/** Sessions of `type` from `from` to `to` (inclusive). */
export function countSessions(userId: string, type: TrainingType, from: string, to: string) {
  return prisma.trainingSession.count({ where: { userId, type, date: { gte: toDbDate(from), lte: toDbDate(to) } } });
}
