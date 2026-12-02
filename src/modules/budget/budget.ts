import { Prisma } from '../../generated/prisma/client.js';
import { addDays, monthKey } from '../../shared/dates.js';
import type { Money } from '../accounts/balance.js';

export type BudgetDef = { month: string; limit: Money | null; lines: { categoryId: string; amount: Money }[] };
/** One EXPENSE (account or card purchase, by purchase date; an installment by its invoice month). Transfers, RESERVE and CARD_PAYMENT never get here. */
export type Expense = { month: string; categoryId: string | null; amount: Money };
export type Status = 'OK' | 'NEAR' | 'OVER';

const D = (v: Money) => new Prisma.Decimal(v);
export const NEAR_PCT = 0.8;
export const nextMonth = (m: string) => monthKey(addDays(`${m}-28`, 4));
export const prevMonth = (m: string) => monthKey(addDays(`${m}-01`, -1));

/** Under 80% = OK, from 80% up to the limit itself = NEAR, above it = OVER. */
export function status(spent: Money, budget: Money): Status {
  if (D(spent).gt(D(budget))) return 'OVER';
  return D(spent).gte(D(budget).times(NEAR_PCT)) ? 'NEAR' : 'OK';
}

/** The budget in force in `month`: its own, else a copy of the latest earlier one. `defs` sorted by month. */
export const budgetFor = (defs: readonly BudgetDef[], month: string): BudgetDef | null => defs.filter((d) => d.month <= month).at(-1) ?? null;

/** Spending of one month per category (null = uncategorized). */
export function spentByCategory(expenses: readonly Expense[], month: string) {
  const out = new Map<string | null, Prisma.Decimal>();
  for (const e of expenses) if (e.month === month) out.set(e.categoryId, (out.get(e.categoryId) ?? D(0)).plus(D(e.amount)));
  return out;
}
const total = (m: Map<string | null, Prisma.Decimal>) => [...m.values()].reduce((s, v) => s.plus(v), D(0));

export type ClosedMonth = { month: string; within: boolean; under10: boolean; noOver: boolean };

/**
 * Every month already over on `today`, from the first budget on. `within` = spent ≤ the overall cap (no cap = false);
 * `under10` = spent ≤ 90% of it; `noOver` = has category limits and none was passed.
 */
export function closedMonths(defs: readonly BudgetDef[], expenses: readonly Expense[], today: string): ClosedMonth[] {
  const out: ClosedMonth[] = [];
  if (!defs.length) return out;
  for (let m = defs[0].month; m < monthKey(today); m = nextMonth(m)) {
    const b = budgetFor(defs, m)!, spent = spentByCategory(expenses, m), sum = total(spent);
    out.push({
      month: m,
      within: b.limit !== null && sum.lte(D(b.limit)),
      under10: b.limit !== null && sum.lte(D(b.limit).times(0.9)),
      noOver: b.lines.length > 0 && b.lines.every((l) => (spent.get(l.categoryId) ?? D(0)).lte(D(l.amount))),
    });
  }
  return out;
}

/** Closed months in a row within the overall cap, ending at the last closed month. */
export function budgetStreak(months: readonly ClosedMonth[]): number {
  let n = 0;
  for (let i = months.length - 1; i >= 0 && months[i].within; i--) n++;
  return n;
}

/** Longest run of closed months within the overall cap. */
export function bestBudgetStreak(months: readonly ClosedMonth[]): number {
  let best = 0, run = 0;
  for (const m of months) { run = m.within ? run + 1 : 0; best = Math.max(best, run); }
  return best;
}
