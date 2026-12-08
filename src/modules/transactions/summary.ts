import { Prisma } from '../../generated/prisma/client.js';
import type { ReserveMoveKind, TxKind } from '../../generated/prisma/client.js';
import { addDays, monthKey } from '../../shared/dates.js';
import type { Money } from '../accounts/balance.js';

type SummaryTx = {
  kind: TxKind; amount: Money; reserveKind?: ReserveMoveKind | null;
  category: { id: string; name: string; color: string } | null;
};

const zero = () => new Prisma.Decimal(0);

/**
 * One month of transactions. RESERVE is money saved, not spent: it never counts as expense.
 * A card purchase is an EXPENSE in its booking month (booking.ts: the invoice's due month), so CARD_PAYMENT (paying the invoice) counts nowhere.
 */
export function monthSummary(txs: readonly SummaryTx[]) {
  let income = zero(), expense = zero(), reserved = zero();
  const cats = new Map<string | null, { categoryId: string | null; name: string; color: string; total: Prisma.Decimal }>();
  for (const t of txs) {
    const a = new Prisma.Decimal(t.amount);
    if (t.kind === 'INCOME') income = income.plus(a);
    else if (t.kind === 'RESERVE') reserved = t.reserveKind === 'WITHDRAW' ? reserved.minus(a) : reserved.plus(a);
    else if (t.kind === 'EXPENSE') {
      expense = expense.plus(a);
      const key = t.category?.id ?? null;
      const c = cats.get(key) ?? { categoryId: key, name: t.category?.name ?? 'Sem categoria', color: t.category?.color ?? '#8A8A8A', total: zero() };
      c.total = c.total.plus(a);
      cats.set(key, c);
    }
  }
  return {
    income: income.toFixed(2), expense: expense.toFixed(2), reserved: reserved.toFixed(2),
    net: income.minus(expense).minus(reserved).toFixed(2),
    savingsRate: income.isZero() ? null : reserved.div(income).toDecimalPlaces(4).toNumber(),
    byCategory: [...cats.values()].sort((x, y) => y.total.comparedTo(x.total)).map((c) => ({ ...c, total: c.total.toFixed(2) })),
  };
}

const prevMonth = (m: string) => monthKey(addDays(`${m}-01`, -1));

/**
 * Consecutive months with income − expense > 0, ending at `month`.
 * The current month is still in progress: if it is not positive yet, the streak ends at the previous month instead.
 */
export function positiveMonthsStreak(incomeMinusExpense: ReadonlyMap<string, Money>, month: string, today: string): number {
  const positive = (m: string) => new Prisma.Decimal(incomeMinusExpense.get(m) ?? 0).gt(0);
  let m = month === monthKey(today) && !positive(month) ? prevMonth(month) : month;
  let streak = 0;
  for (; positive(m); m = prevMonth(m)) streak++;
  return streak;
}
