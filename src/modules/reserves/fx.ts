import { Prisma } from '../../generated/prisma/client.js';
import type { ReserveMoveKind } from '../../generated/prisma/client.js';
import { monthKey } from '../../shared/dates.js';
import type { Money } from '../accounts/balance.js';
import { positiveMonthsStreak } from '../transactions/summary.js';

type FxMove = { kind: ReserveMoveKind; amount: Money; brlAmount: Money | null };
const D = (v: Money) => new Prisma.Decimal(v);

/**
 * Euro position at weighted average cost. `moves` are the EUR reserves' moves in chronological order.
 * FX_BUY adds euros and their BRL cost; a WITHDRAW takes out its share of the cost (the average stays);
 * a plain EUR DEPOSIT has no BRL cost, so it enters at the running average (zero before any buy).
 */
export function fxSummary(moves: readonly FxMove[], todayRate: Money | null) {
  let eur = D(0), paid = D(0);
  for (const m of moves) {
    const a = D(m.amount);
    const avg = eur.gt(0) ? paid.div(eur) : D(0);
    if (m.kind === 'FX_BUY') paid = paid.plus(m.brlAmount ?? 0);
    else if (m.kind === 'DEPOSIT') paid = paid.plus(a.times(avg));
    else paid = eur.gt(a) ? paid.minus(a.times(avg)) : D(0);
    eur = m.kind === 'WITHDRAW' ? eur.minus(a) : eur.plus(a);
  }
  const value = todayRate === null ? null : eur.times(todayRate).toDecimalPlaces(2);
  const gain = value && value.minus(paid.toDecimalPlaces(2));
  return {
    eurBalance: eur.toFixed(2),
    brlPaid: paid.toFixed(2),
    avgRate: eur.gt(0) ? paid.div(eur).toFixed(6) : null,
    todayRate: todayRate === null ? null : D(todayRate).toFixed(6),
    valueBrl: value?.toFixed(2) ?? null,
    gainBrl: gain?.toFixed(2) ?? null,
    gainPct: gain && paid.gt(0) ? gain.div(paid).toDecimalPlaces(4).toNumber() : null,
  };
}

/** Months in a row with ≥1 deposit or euro buy, ending this month if it already has one, else the previous month. */
export function monthlyDepositStreak(days: readonly string[], today: string): number {
  const months = new Map(days.map((d) => [monthKey(d), 1]));
  return positiveMonthsStreak(months, monthKey(today), today);
}
