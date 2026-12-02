import type { Goal, GoalEntry, GoalKind } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { BadRequestError, NotFoundError } from '../../shared/errors/index.js';
import { fromDbDate, monthKey, toDbDate, todayLocal } from '../../shared/dates.js';
import { goalReserveValue } from '../reserves/balance.js';
import { loadWeightSeries } from '../body/weigh-ins.service.js';
import { totalSats } from '../btc/btc.service.js';
import { countSessions } from '../training/training.service.js';
import { customValue, evaluate, hasData, monthSummary, type GoalSpec } from './engine.js';
import type { z } from 'zod';
import type { createGoalSchema, entrySchema, updateGoalSchema } from './goals.schema.js';

export const DEFAULT_SPAIN_DATE = '2027-10-01';
const ORDER: GoalKind[] = ['SPAIN_RESERVE', 'BTC_SATS', 'TRAINING_JIU', 'TRAINING_GYM', 'WEIGHT', 'CUSTOM'];

type Seed = { kind: GoalKind; title: string; target: number; unit: string; startDate: string; deadline: string; deadlineMax?: string; startValue: number };
const fixedGoals = (today: string, firstWeight: { date: string; weightKg: number } | null): Seed[] => [
  { kind: 'SPAIN_RESERVE', title: 'Reserva Espanha', target: 70000, unit: 'BRL', startDate: today, deadline: '2027-06-30', deadlineMax: '2027-08-30', startValue: 0 },
  { kind: 'BTC_SATS', title: 'Bitcoin', target: 5_000_000, unit: 'sats', startDate: today, deadline: '2027-12-31', startValue: 0 },
  { kind: 'TRAINING_JIU', title: 'Jiu-jitsu', target: 150, unit: 'treinos', startDate: '2027-01-01', deadline: '2027-12-31', startValue: 0 },
  { kind: 'TRAINING_GYM', title: 'Academia', target: 150, unit: 'treinos', startDate: '2027-01-01', deadline: '2027-12-31', startValue: 0 },
  { kind: 'WEIGHT', title: 'Peso', target: 77, unit: 'kg', startDate: firstWeight?.date ?? today, deadline: '2027-05-31', startValue: firstWeight?.weightKg ?? 77 },
];

/** Creates settings, the five fixed goals and the Spain reserve exactly once per user. */
// Users already seeded on this warm instance: skip the seeding transaction on every GET.
const seeded = new Set<string>();
export async function ensureGoals(userId: string) {
  if (seeded.has(userId)) return;
  await prisma.$transaction(async (tx) => {
    await tx.userSettings.createMany({ data: [{ userId, spainDate: toDbDate(DEFAULT_SPAIN_DATE) }], skipDuplicates: true });
    // Claiming the flag row-locks it: a parallel first call waits here and then sees goalsSeeded = true.
    const { count } = await tx.userSettings.updateMany({ where: { userId, goalsSeeded: false }, data: { goalsSeeded: true } });
    if (!count) return;
    const [first] = await loadWeightSeries(userId);
    const seeds = fixedGoals(todayLocal(), first ?? null);
    for (const s of seeds) {
      const goal = await tx.goal.create({
        data: {
          userId, kind: s.kind, title: s.title, target: s.target, unit: s.unit, startValue: s.startValue,
          startDate: toDbDate(s.startDate), deadline: toDbDate(s.deadline), deadlineMax: s.deadlineMax ? toDbDate(s.deadlineMax) : null,
        },
      });
      if (s.kind === 'SPAIN_RESERVE') {
        await tx.reserve.create({ data: { userId, name: 'Reserva Espanha', currency: 'BRL', countsTowardGoalId: goal.id } });
      }
    }
  });
  seeded.add(userId);
}

export const toSpec = (g: Goal): GoalSpec => ({
  kind: g.kind, target: g.target.toNumber(), startValue: g.startValue.toNumber(), startDate: fromDbDate(g.startDate),
  deadline: fromDbDate(g.deadline), deadlineMax: g.deadlineMax ? fromDbDate(g.deadlineMax) : null,
});
const toEntryDto = (e: GoalEntry) => ({ id: e.id, date: fromDbDate(e.date), value: e.value.toNumber(), note: e.note });

/** Each module's value for the goal on `day`; null = no data at all. */
async function currentValue(userId: string, g: Goal, day: string): Promise<number | null> {
  switch (g.kind) {
    case 'SPAIN_RESERVE':
      return (await goalReserveValue(prisma, g.id, day)).total.toNumber();
    case 'WEIGHT': {
      return (await loadWeightSeries(userId, day)).at(-1)?.weightKg ?? null;
    }
    case 'CUSTOM': {
      const rows = await prisma.goalEntry.findMany({ where: { goalId: g.id, date: { lte: toDbDate(day) } }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] });
      return customValue(g.aggregation, g.startValue.toNumber(), rows.map(toEntryDto));
    }
    case 'BTC_SATS':
      return totalSats(prisma, userId, day);
    case 'TRAINING_JIU':
    case 'TRAINING_GYM': {
      const deadline = fromDbDate(g.deadline);
      return countSessions(userId, g.kind === 'TRAINING_JIU' ? 'JIU' : 'GYM', fromDbDate(g.startDate), day < deadline ? day : deadline);
    }
  }
}

/** Spain goal: BRL reserves + EUR reserves × today's quote, with the parts (stale = euros left out or valued at an old quote). */
async function spainParts(g: Goal, today: string) {
  const v = await goalReserveValue(prisma, g.id, today);
  return {
    current: v.total.toNumber(),
    reserve: { brl: v.brl.toFixed(2), eur: v.eur.toFixed(2), eurRate: v.rate?.toFixed(6) ?? null, eurInBrl: v.rate ? v.eur.times(v.rate).toFixed(2) : null, stale: v.stale },
  };
}

async function goalView(userId: string, g: Goal, today: string) {
  const spec = toSpec(g);
  const spain = g.kind === 'SPAIN_RESERVE' ? await spainParts(g, today) : null;
  const current = spain ? spain.current : await currentValue(userId, g, today);
  const entries = g.kind === 'CUSTOM' ? await prisma.goalEntry.count({ where: { goalId: g.id, date: { lte: toDbDate(today) } } }) : 0;
  const progress = evaluate(spec, current ?? spec.startValue, today);
  return {
    id: g.id, title: g.title, unit: g.unit, aggregation: g.aggregation, ...spec, ...progress,
    status: hasData(g.kind, current, entries) ? progress.status : ('NO_DATA' as const), current,
    ...(spain && { reserve: spain.reserve }),
  };
}

/** Every goal as of `today` (a past day replays the values and the pace on that day). */
export async function listGoals(userId: string, today = todayLocal()) {
  await ensureGoals(userId);
  const rows = await prisma.goal.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
  rows.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind)); // stable: customs keep creation order
  const goals = await Promise.all(rows.map((g) => goalView(userId, g, today)));
  return { month: monthKey(today), ...monthSummary(goals.map((g) => g.status)), goals };
}

async function getGoal(userId: string, id: string) {
  const g = await prisma.goal.findFirst({ where: { id, userId } });
  if (!g) throw new NotFoundError('Goal');
  return g;
}

export async function getGoalByKind(userId: string, kind: Exclude<GoalKind, 'CUSTOM'>) {
  await ensureGoals(userId);
  return prisma.goal.findFirstOrThrow({ where: { userId, kind } });
}

function assertWindow(w: { startDate: string; deadline: string; deadlineMax: string | null }) {
  if (w.deadline < w.startDate) throw new BadRequestError('O prazo vem antes do início');
  if (w.deadlineMax && w.deadlineMax < w.deadline) throw new BadRequestError('A data limite vem antes da data ideal');
}

export async function createGoal(userId: string, input: z.infer<typeof createGoalSchema>) {
  await ensureGoals(userId);
  const startDate = input.startDate ?? todayLocal();
  const deadlineMax = input.deadlineMax ?? null;
  assertWindow({ startDate, deadline: input.deadline, deadlineMax });
  const g = await prisma.goal.create({
    data: {
      userId, kind: 'CUSTOM', title: input.title, target: input.target, unit: input.unit, startValue: input.startValue,
      aggregation: input.aggregation, startDate: toDbDate(startDate), deadline: toDbDate(input.deadline),
      deadlineMax: deadlineMax ? toDbDate(deadlineMax) : null,
    },
  });
  return goalView(userId, g, todayLocal());
}

export async function updateGoal(userId: string, id: string, input: z.infer<typeof updateGoalSchema>) {
  const g = await getGoal(userId, id);
  if (g.kind !== 'CUSTOM' && (input.unit !== undefined || input.aggregation !== undefined)) {
    throw new BadRequestError('Metas fixas não mudam unidade nem tipo de progresso');
  }
  const cur = toSpec(g);
  assertWindow({
    startDate: input.startDate ?? cur.startDate,
    deadline: input.deadline ?? cur.deadline,
    deadlineMax: input.deadlineMax !== undefined ? input.deadlineMax : cur.deadlineMax,
  });
  const { startDate, deadline, deadlineMax, ...rest } = input;
  const row = await prisma.goal.update({
    where: { id },
    data: {
      ...rest,
      ...(startDate && { startDate: toDbDate(startDate) }),
      ...(deadline && { deadline: toDbDate(deadline) }),
      ...(deadlineMax !== undefined && { deadlineMax: deadlineMax ? toDbDate(deadlineMax) : null }),
    },
  });
  return goalView(userId, row, todayLocal());
}

export async function deleteGoal(userId: string, id: string) {
  const g = await getGoal(userId, id);
  if (g.kind !== 'CUSTOM') throw new BadRequestError('Metas fixas não podem ser apagadas');
  await prisma.goal.delete({ where: { id } });
}

async function getCustomGoal(userId: string, id: string) {
  const g = await getGoal(userId, id);
  if (g.kind !== 'CUSTOM') throw new BadRequestError('Só metas personalizadas recebem registros');
  return g;
}

export async function listEntries(userId: string, goalId: string) {
  await getGoal(userId, goalId);
  const rows = await prisma.goalEntry.findMany({ where: { goalId }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] });
  return rows.map(toEntryDto);
}

export async function addEntry(userId: string, goalId: string, input: z.infer<typeof entrySchema>) {
  await getCustomGoal(userId, goalId);
  return toEntryDto(await prisma.goalEntry.create({ data: { goalId, date: toDbDate(input.date), value: input.value, note: input.note ?? null } }));
}

export async function deleteEntry(userId: string, goalId: string, entryId: string) {
  await getGoal(userId, goalId);
  const { count } = await prisma.goalEntry.deleteMany({ where: { id: entryId, goalId } });
  if (!count) throw new NotFoundError('Entry');
}

export async function getSettings(userId: string) {
  await ensureGoals(userId);
  const s = await prisma.userSettings.findUniqueOrThrow({ where: { userId } });
  return { spainDate: fromDbDate(s.spainDate) };
}

export async function setSettings(userId: string, spainDate: string) {
  await ensureGoals(userId);
  const s = await prisma.userSettings.update({ where: { userId }, data: { spainDate: toDbDate(spainDate) } });
  return { spainDate: fromDbDate(s.spainDate) };
}
