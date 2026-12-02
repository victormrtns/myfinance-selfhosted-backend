import { Prisma } from '../../generated/prisma/client.js';
import type { ReserveMoveKind } from '../../generated/prisma/client.js';
import type { Money } from '../accounts/balance.js';

type Move = { date: string; kind: ReserveMoveKind; amount: Money };

/** FX_BUY adds like a deposit. True if the end-of-day running balance is below zero on `from` or any later day (moves of one day net out). */
export function goesNegativeFrom(moves: readonly Move[], from: string): boolean {
  const byDay = new Map<string, Prisma.Decimal>();
  for (const m of moves) {
    const a = new Prisma.Decimal(m.amount);
    byDay.set(m.date, (byDay.get(m.date) ?? new Prisma.Decimal(0)).plus(m.kind === 'WITHDRAW' ? a.neg() : a));
  }
  let balance = new Prisma.Decimal(0);
  for (const d of [...byDay.keys()].sort()) {
    balance = balance.plus(byDay.get(d)!);
    if (d >= from && balance.lt(0)) return true;
  }
  return false;
}

/** Highest 10% step of `target` that the balance crossed going from `before` to `after` (capped at 100), or null. */
export function crossedMilestone(before: Money, after: Money, target: Money): { pct: number } | null {
  const t = new Prisma.Decimal(target);
  if (t.lte(0)) return null;
  const step = (v: Money) => Math.min(10, new Prisma.Decimal(v).div(t).times(10).floor().toNumber());
  const s = step(after);
  return s > step(before) ? { pct: s * 10 } : null;
}
