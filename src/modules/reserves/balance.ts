import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { toDbDate } from '../../shared/dates.js';
import { getQuote, getQuoteOn } from '../quotes/quotes.service.js';

/** Deposits and euro buys minus withdrawals of the matching moves (in the reserve's own currency). Works inside a transaction too. */
export async function sumMoves(db: Prisma.TransactionClient, where: Prisma.ReserveMoveWhereInput): Promise<Prisma.Decimal> {
  const rows = await db.reserveMove.groupBy({ by: ['kind'], where, _sum: { amount: true } });
  let total = new Prisma.Decimal(0);
  for (const r of rows) total = r.kind === 'WITHDRAW' ? total.minus(r._sum.amount ?? 0) : total.plus(r._sum.amount ?? 0);
  return total;
}

const towardGoal = (goalId: string, currency: 'BRL' | 'EUR', day?: string): Prisma.ReserveMoveWhereInput =>
  ({ ...(day && { date: { lte: toDbDate(day) } }), reserve: { countsTowardGoalId: goalId, currency } });

/** Today's (or `day`'s) EUR-BRL bid, or null when no quote can be had (network down and nothing cached). */
export const eurRate = async (day?: string) => {
  const q = await (day ? getQuoteOn('EUR-BRL', day) : getQuote('EUR-BRL')).catch(() => null);
  return q && { rate: new Prisma.Decimal(q.bid), stale: q.stale };
};

/**
 * What the reserves toward a goal are worth in BRL: BRL reserves + EUR reserves × today's quote.
 * The quote is only fetched when there are euros; without one, only BRL counts and `stale` is set.
 */
export async function goalReserveValue(db: Prisma.TransactionClient, goalId: string, day?: string, quote?: { rate: Prisma.Decimal; stale: boolean } | null) {
  const [brl, eur] = await Promise.all([sumMoves(db, towardGoal(goalId, 'BRL', day)), sumMoves(db, towardGoal(goalId, 'EUR', day))]);
  const q = eur.isZero() ? null : quote !== undefined ? quote : await eurRate();
  return {
    brl, eur, rate: q?.rate ?? null,
    stale: !eur.isZero() && (!q || q.stale),
    total: q ? brl.plus(eur.times(q.rate)).toDecimalPlaces(2) : brl,
  };
}

/** Does any EUR reserve toward the goal hold euros? (Decides whether a quote is worth fetching.) */
export const hasEuros = async (goalId: string) => !(await sumMoves(prisma, towardGoal(goalId, 'EUR'))).isZero();
