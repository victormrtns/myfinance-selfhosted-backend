import { Prisma } from '../../generated/prisma/client.js';
import type { Goal, GoalKind } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { addDays, daysInRange, fromDbDate, monthKey, toDbDate, todayLocal, weekStart } from '../../shared/dates.js';
import { mergeWeightSeries } from '../body/weight-series.js';
import { dayQualifies, streakOf, type DayFacts } from '../diet/day-status.js';
import { customValue, goalStatus, isDecreasing } from '../goals/engine.js';
import { toSpec } from '../goals/goals.service.js';
import { getQuoteOn } from '../quotes/quotes.service.js';
import { eurRate } from '../reserves/balance.js';
import { fxSummary } from '../reserves/fx.js';
import { bestBudgetStreak, closedMonths } from '../budget/budget.js';
import { loadBudgetData } from '../budget/budget.service.js';
import type { Facts } from './rules.js';

const FIXED: GoalKind[] = ['SPAIN_RESERVE', 'BTC_SATS', 'TRAINING_JIU', 'TRAINING_GYM', 'WEIGHT'];
/** "Comprou na baixa" needs at least this many quoted days in the 30 before the buy, or one odd day would be "the average". */
export const MIN_QUOTE_DAYS = 5;
/** The network may only cost this much; after it, the cached quote (or none) is used. */
const NETWORK_MS = 2500;

const r2 = (n: number) => Math.round(n * 100) / 100;
const lastDayOfMonth = (month: string) => addDays(`${monthKey(addDays(`${month}-01`, 31))}-01`, -1);
const within = <T>(p: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms).unref())]);

/** Longest run of `true`. */
export function bestRun(flags: boolean[]): number {
  let best = 0, run = 0;
  for (const f of flags) { run = f ? run + 1 : 0; best = Math.max(best, run); }
  return best;
}

/** Last day of every month from `from`'s month that is already over on `today`. */
export function closedMonthEnds(from: string, today: string): string[] {
  const out: string[] = [];
  for (let end = lastDayOfMonth(monthKey(from)); end < today; end = lastDayOfMonth(monthKey(addDays(end, 1)))) out.push(end);
  return out;
}

/** Did any buy pay less than the average quote of the 30 days before it? */
export function boughtBelowAverage(buys: { date: string; rate: number }[], quotes: { date: string; bid: number }[]): boolean {
  return buys.some((b) => {
    const w = quotes.filter((q) => q.date >= addDays(b.date, -30) && q.date < b.date);
    return w.length >= MIN_QUOTE_DAYS && b.rate < w.reduce((s, q) => s + q.bid, 0) / w.length;
  });
}

/** One DayFacts per day from the first check-in to today (same rule as /diet/streak), from logs grouped by day and meal. */
export function dietDays(
  meals: { date: string; kcal: number }[], checkIns: { date: string; kcalTarget: number }[], today: string,
): DayFacts[] {
  if (!checkIns.length || checkIns[0].date > today) return [];
  const byDay = new Map<string, { meals: number; kcal: number }>();
  for (const m of meals) {
    const d = byDay.get(m.date) ?? { meals: 0, kcal: 0 };
    byDay.set(m.date, { meals: d.meals + 1, kcal: d.kcal + m.kcal });
  }
  let i = 0;
  return daysInRange(checkIns[0].date, today).map((date) => {
    while (i + 1 < checkIns.length && checkIns[i + 1].date <= date) i++;
    return { date, mealsLogged: byDay.get(date)?.meals ?? 0, kcal: r2(byDay.get(date)?.kcal ?? 0), kcalTarget: checkIns[i].kcalTarget };
  });
}

/**
 * The user's snapshot: fourteen small queries in parallel, everything else in memory (no query per goal, month or medal).
 * `fresh` (GETs only) may go to the network for today's quote and the quote history, capped at NETWORK_MS each;
 * without it only the `quotes` cache is read, so a write never waits on the network.
 */
export async function loadFacts(userId: string, opts: { fresh?: boolean } = {}, today = todayLocal()): Promise<Facts> {
  const day = <T extends { date: Date }>(r: T) => ({ ...r, date: fromDbDate(r.date) });
  const quoteRows = async () => (await prisma.quote.findMany({ where: { pair: 'EUR-BRL' }, orderBy: { date: 'asc' }, select: { date: true, bid: true } }))
    .map((q) => ({ date: fromDbDate(q.date), bid: q.bid.toNumber() })); // ponytail: one row per day, read whole; add a date floor if it ever gets big
  const [goals, settings, moveRows, btcRows, sessionRows, mealRows, checkInRows, weighInRows, diet, entryRows, cachedQuotes, budgetData, loggedDays] = await Promise.all([
    prisma.goal.findMany({ where: { userId } }),
    prisma.userSettings.findUnique({ where: { userId } }),
    prisma.reserveMove.findMany({
      where: { reserve: { userId } }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      select: { date: true, kind: true, amount: true, brlAmount: true, rate: true, reserve: { select: { currency: true, countsTowardGoalId: true } } },
    }),
    prisma.btcEntry.findMany({ where: { userId }, select: { date: true, sats: true } }),
    prisma.trainingSession.findMany({ where: { userId }, select: { date: true, type: true } }),
    prisma.foodLog.groupBy({ by: ['date', 'meal'], where: { userId }, _sum: { kcal: true } }),
    prisma.bodyCheckIn.findMany({ where: { userId }, orderBy: { date: 'asc' }, select: { date: true, weightKg: true, bodyFatPct: true, kcalTarget: true } }),
    prisma.weighIn.findMany({ where: { userId }, select: { date: true, weightKg: true, fasting: true } }),
    prisma.dietSettings.findUnique({ where: { userId } }),
    prisma.goalEntry.findMany({
      where: { goal: { userId, kind: 'CUSTOM' } }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }], select: { goalId: true, date: true, value: true },
    }),
    quoteRows(),
    loadBudgetData(userId),
    prisma.transaction.findMany({ where: { userId }, select: { date: true }, distinct: ['date'] }),
  ]);
  const moves = moveRows.map(day), btc = btcRows.map(day), sessions = sessionRows.map(day), checkIns = checkInRows.map(day);
  const entries = entryRows.map(day);
  const goalOf = (kind: GoalKind) => goals.find((g) => g.kind === kind);

  // Euro: position at average cost, and the quote that values it.
  const eurMoves = moves.filter((m) => m.reserve.currency === 'EUR');
  const buys = eurMoves.filter((m) => m.kind === 'FX_BUY');
  const pricedBuys = buys.flatMap((b) => (b.rate ? [{ date: b.date, rate: b.rate.toNumber() }] : []));
  let quotes = cachedQuotes;
  let rate = quotes.length ? new Prisma.Decimal(quotes[quotes.length - 1].bid) : null;
  if (opts.fresh && eurMoves.length) {
    rate = (await within(eurRate(), NETWORK_MS))?.rate ?? rate;
    // A buy with too little quote history around it: backfill once (getQuoteOn stores every day from there to yesterday).
    const quotedDays = (d: string) => quotes.filter((q) => q.date >= addDays(d, -30) && q.date < d).length;
    const thin = pricedBuys.find((b) => b.date > addDays(today, -300) && quotedDays(b.date) < MIN_QUOTE_DAYS);
    if (thin) {
      await within(getQuoteOn('EUR-BRL', addDays(thin.date, -30)), NETWORK_MS);
      quotes = await quoteRows();
    }
  }
  const fx = fxSummary(eurMoves, rate);

  // Every goal's value on any day, from the rows already loaded (same math as goals.service currentValue).
  const series = mergeWeightSeries(weighInRows.map(day), checkIns);
  const signed = (m: (typeof moves)[number]) => (m.kind === 'WITHDRAW' ? m.amount.neg() : m.amount);
  const reserveAt = (goalId: string, upTo: string) => {
    let brl = new Prisma.Decimal(0), eur = new Prisma.Decimal(0);
    for (const m of moves) {
      if (m.reserve.countsTowardGoalId !== goalId || m.date > upTo) continue;
      if (m.reserve.currency === 'EUR') eur = eur.plus(signed(m)); else brl = brl.plus(signed(m));
    }
    return (rate ? brl.plus(eur.times(rate)) : brl).toDecimalPlaces(2).toNumber();
  };
  const trainedDays = (g: Goal | undefined, type: 'JIU' | 'GYM', upTo: string) => {
    if (!g) return [];
    const from = fromDbDate(g.startDate), to = [upTo, fromDbDate(g.deadline)].sort()[0];
    return sessions.filter((s) => s.type === type && s.date >= from && s.date <= to).map((s) => s.date);
  };
  const valueAt = (g: Goal, upTo: string): number | null => {
    switch (g.kind) {
      case 'SPAIN_RESERVE': return reserveAt(g.id, upTo);
      case 'BTC_SATS': return btc.filter((e) => e.date <= upTo).reduce((s, e) => s + Number(e.sats), 0);
      case 'TRAINING_JIU': return trainedDays(g, 'JIU', upTo).length;
      case 'TRAINING_GYM': return trainedDays(g, 'GYM', upTo).length;
      case 'WEIGHT': return series.filter((p) => p.date <= upTo).at(-1)?.weightKg ?? null;
      case 'CUSTOM':
        return customValue(g.aggregation, g.startValue.toNumber(),
          entries.filter((e) => e.goalId === g.id && e.date <= upTo).map((e) => ({ date: e.date, value: e.value.toNumber() })));
    }
  };
  const onPace = (g: Goal, upTo: string) => {
    const v = valueAt(g, upTo);
    return v !== null && goalStatus(toSpec(g), v, upTo) !== 'BEHIND';
  };
  const reached = (g: Goal) => {
    const v = valueAt(g, today), spec = toSpec(g);
    return v !== null && (isDecreasing(spec) ? v <= spec.target : v >= spec.target);
  };

  // Closed months: was the Spain goal / every goal on pace on the month's last day? A goal only counts in the months
  // it ran from day 1: in the month it starts, the engine's 5% tolerance would call zero progress "on pace".
  const spain = goalOf('SPAIN_RESERVE');
  const firstStart = goals.map((g) => fromDbDate(g.startDate)).sort()[0];
  const months = (firstStart ? closedMonthEnds(firstStart, today) : []).map((end) => {
    const started = goals.filter((g) => fromDbDate(g.startDate) <= `${monthKey(end)}-01`);
    return { spain: !!spain && started.includes(spain) && onPace(spain, end), all: started.length > 0 && started.every((g) => onPace(g, end)) };
  });

  const jiu = trainedDays(goalOf('TRAINING_JIU'), 'JIU', today), gym = new Set(trainedDays(goalOf('TRAINING_GYM'), 'GYM', today));
  const perWeek = new Map<string, number>();
  for (const d of jiu) perWeek.set(weekStart(d), (perWeek.get(weekStart(d)) ?? 0) + 1);

  const margin = diet?.marginPct ?? 5;
  const days = dietDays(mealRows.map((m) => ({ date: fromDbDate(m.date), kcal: m._sum.kcal ?? 0 })), checkIns, today);
  const streak = streakOf(days, today, margin);
  const inByMonth = new Map<string, number>();
  for (const d of days) if (dayQualifies(d, margin)) inByMonth.set(monthKey(d.date), (inByMonth.get(monthKey(d.date)) ?? 0) + 1);
  const monthPcts = [...inByMonth].map(([m, n]) => Math.floor((100 * n) / Number(lastDayOfMonth(m).slice(8))));

  const budgetMonths = closedMonths(budgetData.defs, budgetData.expenses, today);

  const fats = checkIns.flatMap((c) => (c.bodyFatPct === null ? [] : [c.bodyFatPct]));
  const buyMonths = (rows: { date: string }[]) => new Set(rows.map((r) => monthKey(r.date))).size;
  const btcBuys = btc.filter((e) => e.sats > 0n);

  return {
    reserve: {
      deposits: moves.filter((m) => m.kind !== 'WITHDRAW').length,
      valueBrl: spain ? reserveAt(spain.id, today) : 0,
      target: spain?.target.toNumber() ?? 70_000,
      onPaceMonths: bestRun(months.map((m) => m.spain)),
    },
    fx: {
      buys: buys.length, eur: Number(fx.eurBalance), buyMonths: buyMonths(buys),
      boughtBelowAvg: boughtBelowAverage(pricedBuys, quotes), gainPct: fx.gainPct,
    },
    btc: { buys: btcBuys.length, sats: btc.reduce((s, e) => s + Number(e.sats), 0), buyMonths: buyMonths(btcBuys) },
    training: { jiu: jiu.length, gym: gym.size, jiuBestWeek: Math.max(0, ...perWeek.values()), doubleDays: jiu.filter((d) => gym.has(d)).length },
    diet: { streak: streak.current, record: streak.record, bestMonthPct: Math.max(0, ...monthPcts) },
    body: {
      startKg: series[0]?.weightKg ?? null,
      minKg: series.length ? Math.min(...series.map((p) => p.weightKg)) : null,
      targetKg: goalOf('WEIGHT')?.target.toNumber() ?? 77,
      fatLostPts: fats.length ? r2(fats[0] - Math.min(...fats)) : 0,
      checkInThisMonth: checkIns.some((c) => monthKey(c.date) === monthKey(today)),
    },
    goals: {
      configured: FIXED.every((k) => goalOf(k)),
      reached: FIXED.filter((k) => { const g = goalOf(k); return g && reached(g); }).length,
      completeMonths: bestRun(months.map((m) => m.all)),
      daysToSpain: settings ? Math.round((settings.spainDate.getTime() - toDbDate(today).getTime()) / 86_400_000) : null,
    },
    budget: {
      bestStreak: bestBudgetStreak(budgetMonths), under10: budgetMonths.some((m) => m.under10),
      noOver: budgetMonths.some((m) => m.noOver), loggedDays: loggedDays.length,
    },
  };
}
