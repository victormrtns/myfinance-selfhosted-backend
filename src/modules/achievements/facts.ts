import { Prisma } from '../../generated/prisma/client.js';
import type { Goal, GoalKind } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { addDays, daysInRange, fromDbDate, monthKey, toDbDate, todayLocal, weekStart } from '../../shared/dates.js';
import { mergeWeightSeries } from '../body/weight-series.js';
import { dayQualifies, streakOf, type DayFacts } from '../diet/day-status.js';
import { customValue, expectedToDate, hasData, goalStatus, isDecreasing, monthlyPace, progressPct, type GoalSpec } from '../goals/engine.js';
import { toSpec } from '../goals/goals.service.js';
import { getQuote, getQuoteOn, type Pair } from '../quotes/quotes.service.js';
import { eurRate } from '../reserves/balance.js';
import { fxSummary } from '../reserves/fx.js';
import { bestBudgetStreak, closedMonths } from '../budget/budget.js';
import { loadBudgetData } from '../budget/budget.service.js';
import { costBasis } from '../btc/btc.service.js';
import { monthlyParts, needsPrice, nextMonth, type Parts } from '../contributions/contributions.js';
import type { Facts } from './rules.js';

const FIXED: GoalKind[] = ['SPAIN_RESERVE', 'BTC_SATS', 'TRAINING_JIU', 'TRAINING_GYM', 'WEIGHT'];
/** "Comprou na baixa" needs at least this many quoted days in the 30 before the buy, or one odd day would be "the average". */
export const MIN_QUOTE_DAYS = 5;
/** The network may only cost this much; after it, the cached quote (or none) is used. */
const NETWORK_MS = 2500;
const SATS_PER_BTC = 100_000_000;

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

type Quote = { date: string; bid: number };
type Buy = { date: string; rate: number };
const quotedDays = (quotes: Quote[], d: string) => quotes.filter((q) => q.date >= addDays(d, -30) && q.date < d);
/** Did the buy pay less than the average quote of the 30 days before it? */
export function belowAverage(b: Buy, quotes: Quote[]): boolean {
  const w = quotedDays(quotes, b.date);
  return w.length >= MIN_QUOTE_DAYS && b.rate < w.reduce((s, q) => s + q.bid, 0) / w.length;
}
export const boughtBelowAverage = (buys: Buy[], quotes: Quote[]) => buys.some((b) => belowAverage(b, quotes));

const tally = (keys: string[]) => {
  const m = new Map<string, number>();
  for (const k of keys) m.set(k, (m.get(k) ?? 0) + 1);
  return m;
};
const atLeast = (m: Map<string, number>, n: number) => [...m].filter(([, v]) => v >= n).map(([k]) => k).sort();
const nextWeek = (d: string) => addDays(d, 7);
const nextDay = (d: string) => addDays(d, 1);

/** Longest run of keys where each one is `next` of the one before (days, Mondays or months, in any order). */
export function bestConsecutive(keys: Iterable<string>, next: (k: string) => string): number {
  const sorted = [...new Set(keys)].sort();
  let best = 0, run = 0;
  sorted.forEach((k, i) => { run = i > 0 && next(sorted[i - 1]) === k ? run + 1 : 1; best = Math.max(best, run); });
  return best;
}

/** Months (in order) whose value beat every month before it; the first one has nothing to beat. */
export function recordMonths(series: [string, number][]): string[] {
  const out: string[] = [];
  let max = -Infinity;
  series.forEach(([m, v], i) => { if (i > 0 && v > 0 && v > max) out.push(m); max = Math.max(max, v); });
  return out;
}

/** A Saturday and its Sunday both on the diet. */
export const weekendIn = (inDays: ReadonlySet<string>) => [...inDays].some((d) => toDbDate(d).getUTCDay() === 6 && inDays.has(addDays(d, 1)));

/** "Menor peso do ano" only counts once the year has this many weighings before it, or January 1st would win it. */
export const MIN_YEAR_WEIGHINGS = 5;
/** Months in which a weighing went under every earlier one of the same year. `series` ascending. */
export function yearLowMonths(series: { date: string; weightKg: number }[]): string[] {
  const out = new Set<string>();
  let year = '', n = 0, min = Infinity;
  for (const p of series) {
    if (p.date.slice(0, 4) !== year) { year = p.date.slice(0, 4); n = 0; min = Infinity; }
    if (n >= MIN_YEAR_WEIGHINGS && p.weightKg < min) out.add(monthKey(p.date));
    n++; min = Math.min(min, p.weightKg);
  }
  return [...out];
}

/**
 * "Sangue frio": a priced BTC buy made while the priced pool, valued at that buy's own price, was `drop` or more
 * under its cost. Buys without `brlPaid` neither trigger it nor enter the pool. Entries in chronological order.
 */
export function boughtInTheRed(entries: { sats: number; brlPaid: string | null }[], drop = 0.2): boolean {
  return entries.some((e, i) => {
    if (e.sats <= 0 || !e.brlPaid) return false;
    const { pricedSats, paid } = costBasis(entries.slice(0, i)); // ponytail: O(n²), fine for one person's ledger; keep a running pool if it grows
    return paid.gt(0) && pricedSats.times(e.brlPaid).div(e.sats).lte(paid.times(1 - drop));
  });
}

/** At or above the goal's ideal line on `day` (no 5% tolerance, unlike goalStatus). */
export const aheadOfLine = (g: GoalSpec, value: number, day: string) =>
  (isDecreasing(g) ? value <= expectedToDate(g, day) : value >= expectedToDate(g, day));

/**
 * Months that reached the minimum contribution, twice it, or set a new record, from the first month with data to the
 * current one (which counts as soon as it gets there). Same totals as /contributions.
 */
export function contributionMonths(parts: ReadonlyMap<string, Parts>, min: number, today: string) {
  const total = (m: string) => { const p = parts.get(m); return p ? p.reserveBrl.plus(p.eurBrl).plus(p.btcBrl).toNumber() : 0; };
  const month = monthKey(today);
  const first = [...parts.keys()].filter((m) => m <= month).sort()[0];
  const series: [string, number][] = [];
  if (first) for (let m = first; m <= month; m = nextMonth(m)) series.push([m, total(m)]);
  const reached = (target: number) => series.filter(([, v]) => min > 0 && v >= target).map(([m]) => m);
  return {
    min, thisMonth: total(month), hitMonths: reached(min), doubleMonths: reached(2 * min), recordMonths: recordMonths(series),
    bestStreak: bestRun(series.map(([, v]) => min > 0 && v >= min)),
  };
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
 * The user's snapshot: sixteen small queries in parallel, everything else in memory (no query per goal, month or medal).
 * `fresh` (GETs only) may go to the network for today's quote and the quote history, capped at NETWORK_MS each;
 * without it only the `quotes` cache is read, so a write never waits on the network.
 */
export async function loadFacts(userId: string, opts: { fresh?: boolean } = {}, today = todayLocal()): Promise<Facts> {
  const day = <T extends { date: Date }>(r: T) => ({ ...r, date: fromDbDate(r.date) });
  const quoteRows = async (pair: Pair) => (await prisma.quote.findMany({ where: { pair }, orderBy: { date: 'asc' }, select: { date: true, bid: true } }))
    .map((q) => ({ date: fromDbDate(q.date), bid: q.bid.toNumber() })); // ponytail: one row per day, read whole; add a date floor if it ever gets big
  const [goals, settings, moveRows, btcRows, sessionRows, mealRows, checkInRows, weighInRows, diet, entryRows, cachedQuotes, budgetData, loggedDays, cachedBtcQuotes, medals] = await Promise.all([
    prisma.goal.findMany({ where: { userId } }),
    prisma.userSettings.findUnique({ where: { userId } }),
    prisma.reserveMove.findMany({
      where: { reserve: { userId } }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, pairedMoveId: true, date: true, kind: true, amount: true, brlAmount: true, rate: true, reserve: { select: { currency: true, countsTowardGoalId: true } } },
    }),
    prisma.btcEntry.findMany({ where: { userId }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }], select: { date: true, sats: true, brlPaid: true } }),
    prisma.trainingSession.findMany({ where: { userId }, select: { date: true, type: true } }),
    prisma.foodLog.groupBy({ by: ['date', 'meal'], where: { userId }, _sum: { kcal: true } }),
    prisma.bodyCheckIn.findMany({ where: { userId }, orderBy: { date: 'asc' }, select: { date: true, weightKg: true, bodyFatPct: true, kcalTarget: true } }),
    prisma.weighIn.findMany({ where: { userId }, select: { date: true, weightKg: true, fasting: true } }),
    prisma.dietSettings.findUnique({ where: { userId } }),
    prisma.goalEntry.findMany({
      where: { goal: { userId, kind: 'CUSTOM' } }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }], select: { goalId: true, date: true, value: true },
    }),
    quoteRows('EUR-BRL'),
    loadBudgetData(userId),
    prisma.transaction.findMany({ where: { userId }, select: { date: true }, distinct: ['date'] }),
    quoteRows('BTC-BRL'),
    prisma.achievement.count({ where: { userId } }),
  ]);
  const moves = moveRows.map(day), btc = btcRows.map(day), sessions = sessionRows.map(day), checkIns = checkInRows.map(day);
  const entries = entryRows.map(day);
  const goalOf = (kind: GoalKind) => goals.find((g) => g.kind === kind);

  // Euro: position at average cost, and the quote that values it.
  const eurMoves = moves.filter((m) => m.reserve.currency === 'EUR');
  const buys = eurMoves.filter((m) => m.kind === 'FX_BUY');
  const pricedBuys = buys.flatMap((b) => (b.rate ? [{ date: b.date, rate: b.rate.toNumber(), eur: b.amount.toNumber() }] : []));
  // Bitcoin: only buys with `brlPaid` have a price (R$ per BTC); the others stay out of every price rule.
  const ledger = btc.map((e) => ({ date: e.date, sats: Number(e.sats), brlPaid: e.brlPaid?.toFixed(2) ?? null }));
  const pricedBtcBuys = ledger.flatMap((e) => (e.sats > 0 && e.brlPaid ? [{ date: e.date, rate: (Number(e.brlPaid) / e.sats) * SATS_PER_BTC }] : []));
  let quotes = cachedQuotes, btcQuotes = cachedBtcQuotes;
  let rate = quotes.length ? new Prisma.Decimal(quotes[quotes.length - 1].bid) : null;
  let btcRate = btcQuotes.length ? new Prisma.Decimal(btcQuotes[btcQuotes.length - 1].bid) : null;
  if (opts.fresh) {
    // A buy with too little quote history around it: backfill once (getQuoteOn stores every day from there to yesterday).
    const backfill = async (pair: Pair, bought: Buy[], cached: Quote[]) => {
      const thin = bought.find((b) => b.date > addDays(today, -300) && quotedDays(cached, b.date).length < MIN_QUOTE_DAYS);
      if (!thin) return cached;
      await within(getQuoteOn(pair, addDays(thin.date, -30)), NETWORK_MS);
      return quoteRows(pair);
    };
    const [eurNow, btcNow] = await Promise.all([
      eurMoves.length ? within(eurRate(), NETWORK_MS) : null,
      pricedBtcBuys.length ? within(getQuote('BTC-BRL'), NETWORK_MS) : null,
    ]);
    rate = eurNow?.rate ?? rate;
    if (btcNow) btcRate = new Prisma.Decimal(btcNow.bid);
    [quotes, btcQuotes] = await Promise.all([backfill('EUR-BRL', pricedBuys, quotes), backfill('BTC-BRL', pricedBtcBuys, btcQuotes)]);
  }
  const fx = fxSummary(eurMoves, rate);
  const basis = costBasis(ledger);
  const btcValue = btcRate && basis.paid.gt(0) ? basis.pricedSats.div(SATS_PER_BTC).times(btcRate) : null;
  const pct = (value: Prisma.Decimal, paid: Prisma.Decimal) => value.div(paid).minus(1).toDecimalPlaces(4).toNumber();
  const fxPaid = new Prisma.Decimal(fx.brlPaid);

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
    const n = g.kind === 'CUSTOM' ? entries.filter((e) => e.goalId === g.id && e.date <= upTo).length : 0;
    return hasData(g.kind, v, n) && v !== null && goalStatus(toSpec(g), v, upTo) !== 'BEHIND';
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
    const ahead = (g: Goal) => { const v = valueAt(g, end); return v !== null && aheadOfLine(toSpec(g), v, end); };
    return {
      month: monthKey(end), spain: !!spain && started.includes(spain) && onPace(spain, end),
      all: started.length > 0 && started.every((g) => onPace(g, end)), ahead: started.length > 0 && started.every(ahead),
    };
  });
  const progressOf = (g: Goal) => { const v = valueAt(g, today); return v === null ? 0 : progressPct(toSpec(g), v); };

  // Contribution per month, as /contributions does it. A BTC entry that needs a quote uses the cached one of its day.
  // ponytail: cache only (no network here); a day never quoted is left out until /contributions backfills it.
  const priceOn = (d: string) => btcQuotes.filter((q) => q.date <= d && q.date >= addDays(d, -7)).at(-1)?.bid ?? null;
  const { parts } = monthlyParts(
    moves.map((m) => ({ id: m.id, date: m.date, kind: m.kind, currency: m.reserve.currency, amount: m.amount, brlAmount: m.brlAmount, pairedMoveId: m.pairedMoveId })),
    ledger.map((e) => ({ ...e, price: needsPrice(e) ? priceOn(e.date) : null })),
  );
  const minContribution = settings?.minMonthlyContribution?.toNumber()
    ?? (spain ? r2(monthlyPace(toSpec(spain), reserveAt(spain.id, today), today)) : 0);

  const trained = sessions.map((s) => s.date), weighed = weighInRows.map((w) => fromDbDate(w.date));
  const trainedPerMonth = tally(trained.map(monthKey));

  const jiu = trainedDays(goalOf('TRAINING_JIU'), 'JIU', today), gym = new Set(trainedDays(goalOf('TRAINING_GYM'), 'GYM', today));
  const perWeek = new Map<string, number>();
  for (const d of jiu) perWeek.set(weekStart(d), (perWeek.get(weekStart(d)) ?? 0) + 1);

  const margin = diet?.marginPct ?? 5;
  const days = dietDays(mealRows.map((m) => ({ date: fromDbDate(m.date), kcal: m._sum.kcal ?? 0 })), checkIns, today);
  const streak = streakOf(days, today, margin);
  const inByMonth = new Map<string, number>();
  for (const d of days) if (dayQualifies(d, margin)) inByMonth.set(monthKey(d.date), (inByMonth.get(monthKey(d.date)) ?? 0) + 1);
  const inDays = new Set(days.filter((d) => d.date < today && dayQualifies(d, margin)).map((d) => d.date)); // closed days only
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
      depositMonthsRun: bestConsecutive(moves.filter((m) => m.kind !== 'WITHDRAW').map((m) => monthKey(m.date)), nextMonth),
    },
    fx: {
      buys: buys.length, eur: Number(fx.eurBalance), buyMonths: buyMonths(buys),
      boughtBelowAvg: boughtBelowAverage(pricedBuys, quotes), gainPct: fx.gainPct,
      eurBelowAvg: r2(pricedBuys.filter((b) => belowAverage(b, quotes)).reduce((s, b) => s + b.eur, 0)),
    },
    btc: {
      buys: btcBuys.length, sats: btc.reduce((s, e) => s + Number(e.sats), 0), buyMonths: buyMonths(btcBuys),
      gainPct: btcValue && pct(btcValue, basis.paid), boughtBelowAvg: boughtBelowAverage(pricedBtcBuys, btcQuotes), coldBlood: boughtInTheRed(ledger),
    },
    portfolio: { gainPct: btcValue && fx.valueBrl !== null && fxPaid.gt(0) ? pct(btcValue.plus(fx.valueBrl), basis.paid.plus(fxPaid)) : null },
    training: {
      jiu: jiu.length, gym: gym.size, jiuBestWeek: Math.max(0, ...perWeek.values()), doubleDays: jiu.filter((d) => gym.has(d)).length,
      strongMonths: atLeast(trainedPerMonth, 12), thisMonth: trainedPerMonth.get(monthKey(today)) ?? 0,
      weeksRun: bestConsecutive(atLeast(tally(trained.map(weekStart)), 3), nextWeek), daysRun: bestConsecutive(trained, nextDay),
      newYear: trained.some((d) => d.endsWith('-01-01')),
    },
    diet: {
      streak: streak.current, record: streak.record, bestMonthPct: Math.max(0, ...monthPcts), weekendIn: weekendIn(inDays),
      recordMonths: recordMonths([...tally([...inDays].map(monthKey))].sort(([a], [b]) => a.localeCompare(b))),
    },
    body: {
      startKg: series[0]?.weightKg ?? null,
      minKg: series.length ? Math.min(...series.map((p) => p.weightKg)) : null,
      targetKg: goalOf('WEIGHT')?.target.toNumber() ?? 77,
      fatLostPts: fats.length ? r2(fats[0] - Math.min(...fats)) : 0,
      checkInThisMonth: checkIns.some((c) => monthKey(c.date) === monthKey(today)),
      weighWeeksRun: bestConsecutive(atLeast(tally(weighed.map(weekStart)), 3), nextWeek), yearLowMonths: yearLowMonths(series),
    },
    goals: {
      configured: FIXED.every((k) => goalOf(k)),
      reached: FIXED.filter((k) => { const g = goalOf(k); return g && reached(g); }).length,
      completeMonths: bestRun(months.map((m) => m.all)),
      daysToSpain: settings ? Math.round((settings.spainDate.getTime() - toDbDate(today).getTime()) / 86_400_000) : null,
      reachedAny: goals.filter(reached).length,
      // ponytail: "reached today with 30+ days to go"; every write re-evaluates, so the day it is reached is the day it is seen.
      early: goals.some((g) => reached(g) && addDays(today, 30) <= fromDbDate(g.deadline)),
      minProgressPct: goals.length ? Math.floor(Math.min(...goals.map(progressOf))) : 0,
      aheadMonths: months.filter((m) => m.ahead).map((m) => m.month),
    },
    budget: {
      bestStreak: bestBudgetStreak(budgetMonths), under10: budgetMonths.some((m) => m.under10),
      noOver: budgetMonths.some((m) => m.noOver), loggedDays: loggedDays.length,
    },
    contrib: contributionMonths(parts, minContribution, today),
    special: { perfectDay: trained.some((d) => inDays.has(d) && weighed.includes(d)), medals },
  };
}
