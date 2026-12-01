import type { WeighIn } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { NotFoundError } from '../../shared/errors/index.js';
import { fromDbDate, toDbDate } from '../../shared/dates.js';
import { mergeWeightSeries } from './weight-series.js';
import type { z } from 'zod';
import type { weighInBodySchema, weighInRangeSchema } from './body.schema.js';

const toDto = (w: WeighIn) => ({ id: w.id, date: fromDbDate(w.date), weightKg: w.weightKg, fasting: w.fasting, note: w.note });

export async function listWeighIns(userId: string, { from, to }: z.infer<typeof weighInRangeSchema>) {
  const rows = await prisma.weighIn.findMany({
    where: { userId, date: { ...(from && { gte: toDbDate(from) }), ...(to && { lte: toDbDate(to) }) } },
    orderBy: { date: 'desc' },
  });
  return rows.map(toDto);
}

export async function upsertWeighIn(userId: string, day: string, input: z.infer<typeof weighInBodySchema>) {
  const date = toDbDate(day);
  const data = { weightKg: input.weightKg, fasting: input.fasting ?? true, note: input.note ?? null };
  const upsert = () => prisma.weighIn.upsert({ where: { userId_date: { userId, date } }, create: { userId, date, ...data }, update: data });
  // Prisma's upsert is select-then-insert here: two PUTs of the same day race on the unique key; the loser retries as an update.
  const row = await upsert().catch((e: { code?: string }) => { if (e.code === 'P2002') return upsert(); throw e; });
  await syncWeightGoalStart(userId);
  return toDto(row);
}

export async function deleteWeighIn(userId: string, day: string) {
  const { count } = await prisma.weighIn.deleteMany({ where: { userId, date: toDbDate(day) } });
  if (!count) throw new NotFoundError('Weigh-in');
}

/** Weigh-ins ∪ check-in weights up to `upTo` (inclusive), ascending. */
export async function loadWeightSeries(userId: string, upTo?: string) {
  const where = { userId, ...(upTo && { date: { lte: toDbDate(upTo) } }) };
  const [weighIns, checkIns] = await Promise.all([
    prisma.weighIn.findMany({ where, select: { date: true, weightKg: true, fasting: true } }),
    prisma.bodyCheckIn.findMany({ where, select: { date: true, weightKg: true } }),
  ]);
  const day = <T extends { date: Date }>(r: T) => ({ ...r, date: fromDbDate(r.date) });
  return mergeWeightSeries(weighIns.map(day), checkIns.map(day));
}

/** Goals seeded before any weight start the WEIGHT goal at its own target (77 → 77); the first point is the real start. */
export async function syncWeightGoalStart(userId: string) {
  const series = await loadWeightSeries(userId);
  if (series.length !== 1) return;
  await prisma.goal.updateMany({ where: { userId, kind: 'WEIGHT' }, data: { startValue: series[0].weightKg, startDate: toDbDate(series[0].date) } });
}
