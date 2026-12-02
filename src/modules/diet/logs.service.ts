import type { Food, FoodLog, Meal } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { BadRequestError, NotFoundError } from '../../shared/errors/index.js';
import * as dates from '../../shared/dates.js';
import { getUsableFood } from './foods.service.js';
import { kcalTargetOn } from '../body/body.service.js';
import { dayStatus, streakOf, monthPct, type DayFacts } from './day-status.js';
import { dietHistory, historyFrom } from './diet-history.js';
import { MEALS } from './logs.schema.js';

const r2 = (n: number) => Math.round(n * 100) / 100;

export const toLogDto = (l: FoodLog) => ({
  id: l.id, meal: l.meal, foodId: l.foodId, foodName: l.foodName, grams: l.grams, quantity: l.quantity,
  unitName: l.unitName, kcal: l.kcal, protein: l.protein, carbs: l.carbs, fat: l.fat,
});

function amounts(food: Food, grams?: number, quantity?: number) {
  if (quantity !== undefined) {
    if (!food.unitGrams) throw new BadRequestError('Este alimento não tem unidade; informe em gramas');
    grams = quantity * food.unitGrams;
  }
  const g = grams!;
  const f = g / 100;
  return {
    grams: r2(g), quantity: quantity ?? null, unitName: quantity !== undefined ? food.unitName : null,
    kcal: r2(food.kcal100g * f), protein: r2(food.protein100g * f), carbs: r2(food.carbs100g * f), fat: r2(food.fat100g * f),
  };
}

export async function getMargin(userId: string): Promise<number> {
  const s = await prisma.dietSettings.findUnique({ where: { userId } });
  return s?.marginPct ?? 5;
}

export async function setMargin(userId: string, marginPct: number) {
  await prisma.dietSettings.upsert({ where: { userId }, update: { marginPct }, create: { userId, marginPct } });
  return { marginPct };
}

export async function createLog(userId: string, input: { date: string; meal: Meal; foodId: string; grams?: number; quantity?: number }) {
  const food = await getUsableFood(userId, input.foodId);
  const row = await prisma.foodLog.create({
    data: { userId, date: dates.toDbDate(input.date), meal: input.meal, foodId: food.id, foodName: food.name,
      ...amounts(food, input.grams, input.quantity) },
  });
  return toLogDto(row);
}

export async function updateLog(userId: string, id: string, input: { meal?: Meal; grams?: number; quantity?: number }) {
  const row = await prisma.foodLog.findFirst({ where: { id, userId }, include: { food: true } });
  if (!row) throw new NotFoundError('Log');
  let data: Partial<FoodLog> = { ...(input.meal && { meal: input.meal }) };
  if (input.grams !== undefined || input.quantity !== undefined) {
    if (!row.food) throw new BadRequestError('O alimento foi excluído; registre de novo');
    data = { ...data, ...amounts(row.food, input.grams, input.quantity) };
  }
  return toLogDto(await prisma.foodLog.update({ where: { id }, data }));
}

export async function deleteLog(userId: string, id: string) {
  const { count } = await prisma.foodLog.deleteMany({ where: { id, userId } });
  if (!count) throw new NotFoundError('Log');
}

export async function repeatYesterday(userId: string, date: string, meal: Meal) {
  const [source, existing] = await Promise.all([
    prisma.foodLog.findMany({ where: { userId, date: dates.toDbDate(dates.addDays(date, -1)), meal } }),
    prisma.foodLog.findMany({ where: { userId, date: dates.toDbDate(date), meal } }),
  ]);
  // Idempotent against a double tap: skip entries already copied (same food and amount).
  // ponytail: not race-proof for two truly concurrent requests; a unique key would be.
  const key = (l: FoodLog) => `${l.foodId}|${l.foodName}|${l.grams}|${l.quantity}`;
  const have = new Set(existing.map(key));
  const created = [];
  for (const s of source.filter((l) => !have.has(key(l)))) {
    const { id: _id, createdAt: _c, date: _d, ...rest } = s;
    created.push(toLogDto(await prisma.foodLog.create({ data: { ...rest, date: dates.toDbDate(date) } })));
  }
  return created;
}

export async function factsFor(userId: string, from: string, to: string): Promise<DayFacts[]> {
  const [logs, checkIns] = await Promise.all([
    prisma.foodLog.findMany({ where: { userId, date: { gte: dates.toDbDate(from), lte: dates.toDbDate(to) } } }),
    prisma.bodyCheckIn.findMany({ where: { userId, date: { lte: dates.toDbDate(to) } }, orderBy: { date: 'asc' } }),
  ]);
  return dates.daysInRange(from, to).map((date) => {
    const dayLogs = logs.filter((l) => dates.fromDbDate(l.date) === date);
    const target = [...checkIns].reverse().find((c) => dates.fromDbDate(c.date) <= date);
    return {
      date,
      mealsLogged: new Set(dayLogs.map((l) => l.meal)).size,
      kcal: r2(dayLogs.reduce((s, l) => s + l.kcal, 0)),
      kcalTarget: target?.kcalTarget ?? null,
    };
  });
}

export async function getHistory(userId: string, date: string, weeks: number) {
  const from = historyFrom(date, weeks);
  const [facts, marginPct, logs] = await Promise.all([
    from <= date ? factsFor(userId, from, date) : [],
    getMargin(userId),
    prisma.foodLog.groupBy({ by: ['date'], where: { userId, date: { gte: dates.toDbDate(from), lte: dates.toDbDate(date) } }, _sum: { protein: true } }),
  ]);
  const protein = new Map(logs.map((l) => [dates.fromDbDate(l.date), l._sum.protein ?? 0]));
  return dietHistory(facts.map((f) => ({ ...f, protein: protein.get(f.date) ?? 0 })), dates.todayLocal(), marginPct, date, weeks);
}

export async function getDay(userId: string, date: string) {
  const [logs, kcalTarget, marginPct] = await Promise.all([
    prisma.foodLog.findMany({ where: { userId, date: dates.toDbDate(date) }, orderBy: { createdAt: 'asc' } }),
    kcalTargetOn(userId, date),
    getMargin(userId),
  ]);
  const meals = Object.fromEntries(MEALS.map((m) => [m, logs.filter((l) => l.meal === m).map(toLogDto)])) as Record<Meal, ReturnType<typeof toLogDto>[]>;
  const totals = logs.reduce((t, l) => ({ kcal: t.kcal + l.kcal, protein: t.protein + l.protein, carbs: t.carbs + l.carbs, fat: t.fat + l.fat }),
    { kcal: 0, protein: 0, carbs: 0, fat: 0 });
  const mealsLogged = new Set(logs.map((l) => l.meal)).size;
  const facts: DayFacts = { date, mealsLogged, kcal: totals.kcal, kcalTarget };
  return {
    date, kcalTarget, marginPct,
    limitKcal: kcalTarget === null ? null : r2(kcalTarget * (1 + marginPct / 100)),
    status: dayStatus(facts, dates.todayLocal(), marginPct),
    meals,
    totals: { kcal: r2(totals.kcal), protein: r2(totals.protein), carbs: r2(totals.carbs), fat: r2(totals.fat) },
    mealsLogged,
  };
}

export async function getStreak(userId: string, month?: string) {
  const today = dates.todayLocal();
  const m = month ?? dates.monthKey(today);
  const marginPct = await getMargin(userId);
  const first = await prisma.bodyCheckIn.findFirst({ where: { userId }, orderBy: { date: 'asc' } });
  const streakFrom = first ? dates.fromDbDate(first.date) : today;
  const streakFacts = await factsFor(userId, streakFrom <= today ? streakFrom : today, today);
  const { current, record } = streakOf(streakFacts, today, marginPct);

  const monthStart = `${m}-01`;
  const monthEnd = dates.addDays(`${dates.monthKey(dates.addDays(monthStart, 31))}-01`, -1);
  const monthFacts = await factsFor(userId, monthStart, monthEnd);
  return {
    current, record, month: m,
    monthPct: monthPct(monthFacts, today, marginPct),
    days: monthFacts.map((f) => ({ date: f.date, status: dayStatus(f, today, marginPct) })),
  };
}
