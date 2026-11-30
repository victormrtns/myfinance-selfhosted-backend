import type { BodyCheckIn } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { ConflictError, NotFoundError } from '../../shared/errors/index.js';
import { fromDbDate, toDbDate, todayLocal } from '../../shared/dates.js';
import { weightSummary } from './weight-goal.js';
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
  // Goals seeded before any check-in start the WEIGHT goal at its own target (77 → 77); the first check-in is the real start.
  if ((await prisma.bodyCheckIn.count({ where: { userId } })) === 1) {
    await prisma.goal.updateMany({ where: { userId, kind: 'WEIGHT' }, data: { startValue: row.weightKg, startDate: row.date } });
  }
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
  const g = await getGoalByKind(userId, 'WEIGHT');
  const goal = { targetKg: g.target.toNumber(), deadline: fromDbDate(g.deadline) };
  const rows = await prisma.bodyCheckIn.findMany({ where: { userId }, orderBy: { date: 'asc' } });
  const dtos = rows.map(toDto);
  const s = weightSummary({ today, goal, checkIns: dtos });
  return {
    latest: dtos[dtos.length - 1] ?? null,
    kcalTargetToday: await kcalTargetOn(userId, today),
    goal,
    remainingKg: s.remainingKg,
    monthsLeft: s.monthsLeft,
    monthlyPaceKg: s.monthlyPaceKg,
    expected: s.expected,
    history: dtos.map((c) => ({ date: c.date, weightKg: c.weightKg, bodyFatPct: c.bodyFatPct })),
  };
}
