import { prisma } from '../../shared/db/prisma.js';
import { addDays, fromDbDate, monthKey, toDbDate, todayLocal } from '../../shared/dates.js';
import { monthlyReport, monthsEndingAt } from './reports.js';
import { BadRequestError } from '../../shared/errors/index.js';
import { listGoals } from '../goals/goals.service.js';
import * as contributions from '../contributions/contributions.service.js';
import * as training from '../training/training.service.js';
import { loadWeightSeries } from '../body/weigh-ins.service.js';
import { summary as btcSummary } from '../btc/btc.service.js';
import { fxOverview } from '../reserves/reserves.service.js';
import { portfolioSummary } from '../portfolio/portfolio.js';
import { CATALOG } from '../achievements/catalog.js';
import { goalReport, PROJECTION_DAYS, sortReports } from './goals-report.js';

/** Income, expenses, balance and spend by category of `month`, plus the 6 months ending at it. See reports.ts for what counts. */
export async function getMonthlyReport(userId: string, month = monthKey(todayLocal())) {
  const months = monthsEndingAt(month);
  const end = toDbDate(`${monthKey(addDays(`${month}-28`, 4))}-01`);
  const rows = await prisma.transaction.findMany({
    where: {
      userId, kind: { in: ['INCOME', 'EXPENSE'] },
      // An installment's invoice month may differ from its date's month: fetch by either, bucket by invoiceMonth ?? date.
      OR: [{ date: { gte: toDbDate(`${months[0]}-01`), lt: end } }, { invoiceMonth: { in: months } }],
    },
    select: { kind: true, amount: true, date: true, invoiceMonth: true, category: { select: { id: true, name: true, color: true } } },
  });
  return monthlyReport(rows.map((t) => ({
    kind: t.kind as 'INCOME' | 'EXPENSE', amount: t.amount, category: t.category, month: t.invoiceMonth ?? monthKey(fromDbDate(t.date)),
  })), month);
}

const prevMonth = (m: string) => monthKey(addDays(`${m}-01`, -1));
const monthEnd = (m: string) => addDays(`${monthKey(addDays(`${m}-28`, 4))}-01`, -1);
const minDay = (a: string, b: string) => (a < b ? a : b);

/** The month to close: the previous one during the first 3 days of a month, else the current one. */
export const defaultCloseMonth = (today: string) => (Number(today.slice(8)) <= 3 ? prevMonth(monthKey(today)) : monthKey(today));

/** REL-01: the month in blocks, each with the previous month's value, all taken from the modules' own services. */
export async function getMonthClose(userId: string, month?: string) {
  const today = todayLocal();
  const m = month ?? defaultCloseMonth(today);
  if (m > monthKey(today)) throw new BadRequestError('Esse mês ainda não começou');
  const prev = prevMonth(m);
  const asOf = minDay(monthEnd(m), today), prevAsOf = monthEnd(prev);
  const [goals, saved, finance, progress, trNow, trPrev, weight, btcNow, btcPrev, fxNow, fxPrev, unlocked, awards] = await Promise.all([
    listGoals(userId, asOf),
    contributions.summary(userId, m),
    getMonthlyReport(userId, m),
    training.progress(userId, asOf, 1),
    training.summary(userId, asOf),
    training.summary(userId, prevAsOf),
    loadWeightSeries(userId, asOf),
    btcSummary(userId, asOf),
    btcSummary(userId, prevAsOf),
    fxOverview(userId, asOf),
    fxOverview(userId, prevAsOf),
    prisma.achievement.findMany({ where: { userId }, select: { code: true, unlockedAt: true } }),
    prisma.achievementAward.findMany({ where: { userId, period: { in: [m, prev] } }, select: { code: true, period: true } }),
  ]);
  // A medal unlocked in the month or a monthly medal earned for it (once, even when both).
  const medalsOf = (x: string) => new Set([
    ...unlocked.filter((a) => monthKey(todayLocal(a.unlockedAt)) === x).map((a) => a.code),
    ...awards.filter((a) => a.period === x).map((a) => a.code),
  ]);
  const medals = medalsOf(m);
  const pf = (btc: typeof btcNow, fx: typeof fxNow) => ({ ...portfolioSummary(btc, fx), btcPriceBrl: btc.priceBrl, eurRate: fx.todayRate });
  const fin = (x: { income: string; expenses: string; balance: string }) => ({ income: x.income, expenses: x.expenses, balance: x.balance });
  const lastWeight = weight.at(-1);
  return {
    month: m, prevMonth: prev, asOf,
    goals: { onPace: goals.onPace, total: goals.total },
    saved: {
      total: saved.current.total, min: saved.min, minIsSuggested: saved.minIsSuggested, status: saved.current.status,
      incomePct: saved.current.incomePct, stale: saved.stale, prev: saved.months.at(-2)!.total,
    },
    finance: { ...fin(finance), prev: fin(finance.evolution.at(-2)!) },
    training: {
      jiu: trNow.month.JIU, gym: trNow.month.GYM, minutes: progress.month.minutes,
      prev: { jiu: trPrev.month.JIU, gym: trPrev.month.GYM, minutes: progress.prevMonth.minutes },
    },
    diet: { pct: progress.month.dietPct, prev: progress.prevMonth.dietPct },
    body: {
      changeKg: progress.month.weightChangeKg, prev: progress.prevMonth.weightChangeKg,
      weightKg: lastWeight?.weightKg ?? null, weightDate: lastWeight?.date ?? null,
    },
    portfolio: { ...pf(btcNow, fxNow), prev: pf(btcPrev, fxPrev) },
    medals: {
      items: CATALOG.filter((x) => medals.has(x.code)).map(({ code, glyph, name, tier }) => ({ code, glyph, name, tier })),
      prevCount: medalsOf(prev).size,
    },
  };
}

/** REL-02: every goal vs its ideal line, with a projection at the last 60 days' pace, most behind first. */
export async function getGoalsReport(userId: string) {
  const today = todayLocal();
  const pastDay = addDays(today, -PROJECTION_DAYS);
  const now = await listGoals(userId, today);
  const first = now.goals.map((g) => g.startDate).sort()[0] ?? today;
  // Month ends since the earliest start (the last 12 at most) give the real line its points.
  const ends: string[] = [];
  for (let e = monthEnd(prevMonth(monthKey(today))); e >= first && ends.length < 12; e = monthEnd(prevMonth(monthKey(e)))) ends.unshift(e);
  // ponytail: replays listGoals once per day (≤13 × a few queries each); fine for one user, a value-history table if it gets slow.
  const [past, ...history] = await Promise.all([pastDay, ...ends].map((d) => listGoals(userId, d)));
  const valueOn = (list: typeof now, id: string) => list.goals.find((g) => g.id === id)?.current ?? null;
  const goals = sortReports(now.goals.map((g) => goalReport(g, today, valueOn(past, g.id), ends.map((date, i) => ({ date, value: valueOn(history[i], g.id) })))));
  return { today, goals };
}
