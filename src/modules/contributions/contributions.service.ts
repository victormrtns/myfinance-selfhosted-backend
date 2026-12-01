import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { AppError } from '../../shared/errors/index.js';
import { fromDbDate, monthKey, toDbDate, todayLocal } from '../../shared/dates.js';
import { monthlyPace } from '../goals/engine.js';
import { ensureGoals, getGoalByKind, toSpec } from '../goals/goals.service.js';
import { getQuoteOn } from '../quotes/quotes.service.js';
import { goalReserveValue } from '../reserves/balance.js';
import { summary as txSummary } from '../transactions/transactions.service.js';
import { contributionSummary, monthlyParts, needsPrice, nextMonth, type ContribBtc } from './contributions.js';

/** Pace the Spain goal needs: (target − current) ÷ months left until its deadline. */
async function suggestedMin(userId: string) {
  const g = await getGoalByKind(userId, 'SPAIN_RESERVE');
  const today = todayLocal();
  const current = (await goalReserveValue(prisma, g.id, today)).total.toNumber();
  return new Prisma.Decimal(monthlyPace(toSpec(g), current, today)).toDecimalPlaces(2);
}

async function storedMin(userId: string) {
  await ensureGoals(userId); // creates the settings row
  return (await prisma.userSettings.findUniqueOrThrow({ where: { userId } })).minMonthlyContribution;
}

export async function getSettings(userId: string) {
  const min = await storedMin(userId);
  return { min: min?.toFixed(2) ?? null, suggested: (await suggestedMin(userId)).toFixed(2) };
}

export async function setSettings(userId: string, min: string | null) {
  await ensureGoals(userId);
  await prisma.userSettings.update({ where: { userId }, data: { minMonthlyContribution: min } });
  return getSettings(userId);
}

/** BTC-BRL on `day`, null when no quote can be had (API down, nothing cached). */
const btcPrice = (day: string) => getQuoteOn('BTC-BRL', day).then((q) => q.bid).catch((e) => {
  if (e instanceof AppError && e.code === 'QUOTE_UNAVAILABLE') return null;
  throw e;
});

export async function summary(userId: string, month = monthKey(todayLocal())) {
  const today = todayLocal();
  const before = { lt: toDbDate(`${nextMonth(month)}-01`) };
  const [moves, entries, stored, tx] = await Promise.all([
    prisma.reserveMove.findMany({
      where: { reserve: { userId }, date: before },
      select: { id: true, date: true, kind: true, amount: true, brlAmount: true, pairedMoveId: true, reserve: { select: { currency: true } } },
    }),
    prisma.btcEntry.findMany({ where: { userId, date: before }, orderBy: { date: 'asc' } }),
    storedMin(userId),
    txSummary(userId, month),
  ]);
  // Sequential on purpose: the first past day backfills the quote history, the rest hit the DB.
  const prices = new Map<string, string | null>();
  const btc: ContribBtc[] = [];
  for (const e of entries) {
    const date = fromDbDate(e.date), sats = Number(e.sats);
    if (needsPrice({ sats, brlPaid: e.brlPaid }) && !prices.has(date)) prices.set(date, await btcPrice(date));
    btc.push({ date, sats, brlPaid: e.brlPaid, price: prices.get(date) ?? null });
  }
  const { parts, missingPrice } = monthlyParts(
    moves.map((m) => ({ ...m, date: fromDbDate(m.date), currency: m.reserve.currency })),
    btc,
  );
  const min = stored ?? (await suggestedMin(userId));
  return { ...contributionSummary({ parts, month, today, min, minIsSuggested: stored === null, income: tx.income }), stale: missingPrice };
}
