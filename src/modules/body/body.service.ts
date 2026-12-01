import type { BodyCheckIn } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { ConflictError, NotFoundError } from '../../shared/errors/index.js';
import { fromDbDate, toDbDate, todayLocal } from '../../shared/dates.js';
import { weightSummary } from './weight-goal.js';
import { weeklyWeighIns } from './weight-series.js';
import { loadWeightSeries, syncWeightGoalStart } from './weigh-ins.service.js';
import { getGoalByKind } from '../goals/goals.service.js';
import type { z } from 'zod';
import type { createCheckInSchema, updateCheckInSchema } from './body.schema.js';

export const toDto = (c: BodyCheckIn) => ({
  id: c.id, date: fromDbDate(c.date), weightKg: c.weightKg, bodyFatPct: c.bodyFatPct,
  basalKcal: c.basalKcal, kcalTarget: c.kcalTarget, notes: c.notes,
});

export async function listCheckIns(userId: string) {
  const rows = await prisma.bodyCheckIn.findMany({ where: { userId }, orderBy: { date: 'desc' } });
  return rows.map(toDto);
}

export async function createCheckIn(userId: string, input: z.infer<typeof createCheckInSchema>) {
  const exists = await prisma.bodyCheckIn.findUnique({ where: { userId_date: { userId, date: toDbDate(input.date) } } });
  if (exists) throw new ConflictError('There is already a check-in on this date');
  const row = await prisma.bodyCheckIn.create({ data: { ...input, userId, date: toDbDate(input.date) } });
  await syncWeightGoalStart(userId);
  return toDto(row);
}

export async function updateCheckIn(userId: string, id: string, input: z.infer<typeof updateCheckInSchema>) {
  const row = await prisma.bodyCheckIn.findFirst({ where: { id, userId } });
  if (!row) throw new NotFoundError('Check-in');
  const { date, ...rest } = input;
  return toDto(await prisma.bodyCheckIn.update({ where: { id }, data: { ...rest, ...(date && { date: toDbDate(date) }) } }));
}

export async function deleteCheckIn(userId: string, id: string) {
  const { count } = await prisma.bodyCheckIn.deleteMany({ where: { id, userId } });
  if (!count) throw new NotFoundError('Check-in');
}

export async function kcalTargetOn(userId: string, day: string): Promise<number | null> {
  const row = await prisma.bodyCheckIn.findFirst({
    where: { userId, date: { lte: toDbDate(day) } }, orderBy: { date: 'desc' }, select: { kcalTarget: true },
  });
  return row?.kcalTarget ?? null;
}

export async function bodySummary(userId: string) {
  const today = todayLocal();
  const [g, rows, series, kcalTargetToday] = await Promise.all([
    getGoalByKind(userId, 'WEIGHT'),
    prisma.bodyCheckIn.findMany({ where: { userId }, orderBy: { date: 'asc' } }),
    loadWeightSeries(userId),
    kcalTargetOn(userId, today),
  ]);
  const goal = { targetKg: g.target.toNumber(), deadline: fromDbDate(g.deadline) };
  const dtos = rows.map(toDto);
  const s = weightSummary({ today, goal, checkIns: series });
  const bodyFat = new Map(dtos.map((c) => [c.date, c.bodyFatPct]));
  return {
    latest: dtos[dtos.length - 1] ?? null,
    currentKg: s.latestKg,
    kcalTargetToday,
    goal,
    remainingKg: s.remainingKg,
    monthsLeft: s.monthsLeft,
    monthlyPaceKg: s.monthlyPaceKg,
    expected: s.expected,
    ...weeklyWeighIns(series.map((p) => p.date), today),
    history: series.map((p) => ({ ...p, bodyFatPct: p.source === 'CHECK_IN' ? bodyFat.get(p.date) ?? null : null })),
  };
}
