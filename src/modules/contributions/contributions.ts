import { Prisma } from '../../generated/prisma/client.js';
import { addDays, monthKey } from '../../shared/dates.js';
import type { Money } from '../accounts/balance.js';

const D = (v: Money) => new Prisma.Decimal(v);
const SATS_PER_BTC = 100_000_000;

export type ContribMove = {
  id: string; date: string; kind: 'DEPOSIT' | 'WITHDRAW' | 'FX_BUY'; currency: 'BRL' | 'EUR';
  amount: Money; brlAmount: Money | null; pairedMoveId: string | null;
};
/** `price` = BTC-BRL in force on `date` (null when no quote could be had). */
export type ContribBtc = { date: string; sats: number; brlPaid: Money | null; price: Money | null };
export type Parts = { reserveBrl: Prisma.Decimal; eurBrl: Prisma.Decimal; btcBrl: Prisma.Decimal };

export const prevMonth = (m: string) => monthKey(addDays(`${m}-01`, -1));
export const nextMonth = (m: string) => monthKey(addDays(`${m}-28`, 4));

/** Does a BTC entry need a quote? Sells always use the day's price; buys only when `brlPaid` is missing. */
export const needsPrice = (e: Pick<ContribBtc, 'sats' | 'brlPaid'>) => e.sats < 0 || e.brlPaid === null;

/**
 * New money put away per month, in BRL:
 * - BRL reserves: deposits − withdrawals;
 * - euro buys: the R$ paid (FX_BUY.brlAmount). A buy paid from a BRL reserve is money moving between
 *   reserves, not new money: both the FX_BUY and its paired WITHDRAW are left out;
 * - BTC: buys at `brlPaid` (or the day's price × sats), sells negative at the day's price.
 * EUR deposits/withdrawals (in euros, no R$ amount) don't count.
 */
export function monthlyParts(moves: readonly ContribMove[], btc: readonly ContribBtc[]) {
  const parts = new Map<string, Parts>();
  const at = (date: string) => {
    const m = monthKey(date);
    if (!parts.has(m)) parts.set(m, { reserveBrl: D(0), eurBrl: D(0), btcBrl: D(0) });
    return parts.get(m)!;
  };
  const paired = new Set(moves.filter((m) => m.kind === 'FX_BUY' && m.pairedMoveId).map((m) => m.pairedMoveId));
  for (const m of moves) {
    if (m.kind === 'FX_BUY') {
      if (!m.pairedMoveId) at(m.date).eurBrl = at(m.date).eurBrl.plus(m.brlAmount ?? 0);
    } else if (m.currency === 'BRL' && !paired.has(m.id)) {
      const p = at(m.date);
      p.reserveBrl = m.kind === 'DEPOSIT' ? p.reserveBrl.plus(m.amount) : p.reserveBrl.minus(m.amount);
    }
  }
  let missingPrice = false;
  for (const e of btc) {
    let v: Prisma.Decimal;
    if (!needsPrice(e)) v = D(e.brlPaid!);
    else if (e.price === null) { missingPrice = true; continue; }
    else v = D(e.price).times(e.sats).div(SATS_PER_BTC).toDecimalPlaces(2);
    at(e.date).btcBrl = at(e.date).btcBrl.plus(v);
  }
  return { parts, missingPrice };
}

export type Status = 'BELOW' | 'AT' | 'ABOVE';
/** AT = within ±2% of the minimum. */
export function status(total: Money, min: Money): Status {
  const t = D(total), m = D(min);
  if (t.minus(m).abs().lte(m.times(0.02))) return 'AT';
  return t.gt(m) ? 'ABOVE' : 'BELOW';
}

const mean = (xs: Prisma.Decimal[]) => (xs.length ? xs.reduce((a, b) => a.plus(b), D(0)).div(xs.length) : null);
const money = (d: Prisma.Decimal | null) => (d === null ? null : d.toFixed(2));

/**
 * The month's contribution vs the minimum, the previous month and the 3 before it; the last 12 months;
 * streaks of months at the minimum (closed months in a row, plus `month` itself once it reached it
 * — while it is the current month and not there yet, the streak ends at the month before).
 * Months before the first one with any data don't count in averages, streaks or comparisons.
 */
export function contributionSummary(i: { parts: ReadonlyMap<string, Parts>; month: string; today: string; min: Money; minIsSuggested: boolean; income: Money }) {
  const { parts, month, today } = i;
  const min = D(i.min);
  const total = (m: string) => { const p = parts.get(m); return p ? p.reserveBrl.plus(p.eurBrl).plus(p.btcBrl) : D(0); };
  const first = [...parts.keys()].filter((m) => m <= month).sort()[0] ?? month;
  const history: string[] = [];
  for (let m = first; m <= month; m = nextMonth(m)) history.push(m);
  const hit = (m: string) => m >= first && total(m).gte(min);

  const window: string[] = [];
  for (let m = month; window.length < 12; m = prevMonth(m)) window.unshift(m);
  const prior = (n: number) => { const out: string[] = []; for (let m = prevMonth(month); out.length < n && m >= first; m = prevMonth(m)) out.push(m); return out; };

  let streak = 0;
  for (let m = month === monthKey(today) && !hit(month) ? prevMonth(month) : month; hit(m); m = prevMonth(m)) streak++;
  let best = 0, run = 0;
  for (const m of history) { run = hit(m) ? run + 1 : 0; best = Math.max(best, run); }
  let record: { month: string; total: Prisma.Decimal } | null = null;
  for (const m of history) if (total(m).gt(record?.total ?? 0)) record = { month: m, total: total(m) };

  const cur = total(month);
  const prev = prior(1), avg3 = mean(prior(3).map(total));
  const income = D(i.income);
  return {
    min: min.toFixed(2),
    minIsSuggested: i.minIsSuggested,
    months: window.map((m) => {
      const p = parts.get(m);
      return { month: m, total: total(m).toFixed(2), reserveBrl: money(p?.reserveBrl ?? D(0)), eurBrl: money(p?.eurBrl ?? D(0)), btcBrl: money(p?.btcBrl ?? D(0)) };
    }),
    current: {
      month,
      total: cur.toFixed(2),
      vsMin: cur.minus(min).toFixed(2),
      vsPrevMonth: prev.length ? cur.minus(total(prev[0])).toFixed(2) : null,
      vsAvg3: avg3 === null ? null : cur.minus(avg3).toFixed(2),
      incomePct: income.gt(0) ? cur.div(income).times(100).toDecimalPlaces(1).toNumber() : null,
      status: status(cur, min),
    },
    // Months of the window since the first one with data (the current one included).
    avg12: money(mean(window.filter((m) => m >= first).map(total)) ?? D(0)),
    streakAtMin: streak,
    bestStreakAtMin: best,
    recordMonth: record && { month: record.month, total: record.total.toFixed(2) },
  };
}
