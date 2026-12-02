import { Prisma } from '../../generated/prisma/client.js';
import { addDays, monthKey } from '../../shared/dates.js';
import type { Money } from '../accounts/balance.js';

/**
 * One INCOME or EXPENSE row, already placed in its month: `invoiceMonth ?? month of date`, the same rule as the budget
 * (an installment counts in its invoice month, a single card purchase and everything else in the month of its date).
 * TRANSFER, RESERVE and CARD_PAYMENT only move money between the user's own pockets and never get here.
 */
export type ReportTx = { kind: 'INCOME' | 'EXPENSE'; month: string; amount: Money; category: { id: string; name: string; color: string } | null };

const D = (v: Money) => new Prisma.Decimal(v);
export const EVOLUTION_MONTHS = 6;
const prevMonth = (m: string) => monthKey(addDays(`${m}-01`, -1));

/** The `n` months ending at `month`, oldest first. */
export function monthsEndingAt(month: string, n = EVOLUTION_MONTHS): string[] {
  const out = [month];
  while (out.length < n) out.unshift(prevMonth(out[0]));
  return out;
}

export function monthlyReport(txs: readonly ReportTx[], month: string) {
  const totals = new Map(monthsEndingAt(month).map((m) => [m, { income: D(0), expenses: D(0) }]));
  const cats = new Map<string | null, { categoryId: string | null; name: string; color: string; amount: Prisma.Decimal }>();
  for (const t of txs) {
    const tot = totals.get(t.month);
    if (!tot) continue;
    if (t.kind === 'INCOME') { tot.income = tot.income.plus(D(t.amount)); continue; }
    tot.expenses = tot.expenses.plus(D(t.amount));
    if (t.month !== month) continue;
    const key = t.category?.id ?? null;
    const c = cats.get(key) ?? { categoryId: key, name: t.category?.name ?? 'Sem categoria', color: t.category?.color ?? '#8A8A8A', amount: D(0) };
    c.amount = c.amount.plus(D(t.amount));
    cats.set(key, c);
  }
  const evolution = [...totals].map(([m, t]) => ({ month: m, income: t.income.toFixed(2), expenses: t.expenses.toFixed(2), balance: t.income.minus(t.expenses).toFixed(2) }));
  const cur = totals.get(month)!;
  return {
    ...evolution.at(-1)!,
    byCategory: [...cats.values()]
      .sort((x, y) => y.amount.comparedTo(x.amount))
      .map((c) => ({ ...c, amount: c.amount.toFixed(2), pct: c.amount.div(cur.expenses).toDecimalPlaces(4).toNumber() })),
    evolution,
  };
}
