import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { toDbDate } from '../../shared/dates.js';

/** Deposits minus withdrawals of the matching moves. Works inside a transaction too. */
export async function sumMoves(db: Prisma.TransactionClient, where: Prisma.ReserveMoveWhereInput): Promise<Prisma.Decimal> {
  const rows = await db.reserveMove.groupBy({ by: ['kind'], where, _sum: { amount: true } });
  let total = new Prisma.Decimal(0);
  for (const r of rows) total = r.kind === 'DEPOSIT' ? total.plus(r._sum.amount ?? 0) : total.minus(r._sum.amount ?? 0);
  return total;
}

/** BRL balance (up to `day`) of the reserves that count toward a goal. EUR joins in sprint 3. */
export const balanceTowardGoal = (goalId: string, day: string) =>
  sumMoves(prisma, { date: { lte: toDbDate(day) }, reserve: { countsTowardGoalId: goalId, currency: 'BRL' } });
