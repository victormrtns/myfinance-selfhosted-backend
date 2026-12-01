import { Prisma } from '../../generated/prisma/client.js';
import { addDays, monthKey } from '../../shared/dates.js';
import type { Money } from '../accounts/balance.js';

export type InvoiceStatus = 'OPEN' | 'CLOSED' | 'PAID' | 'PARTIAL' | 'OVERDUE';
export type CardTerms = { closingDay: number; dueDay: number };
/** EXPENSE = purchase, INCOME = refund/credit, CARD_PAYMENT = payment booked on `invoiceMonth`. An installment also carries its `invoiceMonth`. */
export type CardEntry = { kind: 'EXPENSE' | 'INCOME' | 'CARD_PAYMENT'; amount: Money; date: string; invoiceMonth?: string | null };

const D = (v: Money = 0) => new Prisma.Decimal(v);

export const addMonths = (m: string, n: number): string =>
  new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);
const daysInMonth = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
/** Day `d` of month `m`, clamped to the month length (31 → 28 in February). */
export const dayIn = (m: string, d: number) => `${m}-${String(Math.min(d, daysInMonth(m))).padStart(2, '0')}`;

/** The invoice of month M closes in M. */
export const closingDate = (m: string, c: CardTerms) => dayIn(m, c.closingDay);
/** Due in the same month when the due day comes after the closing day, otherwise in the next month. */
export const dueDate = (m: string, c: CardTerms) => dayIn(c.dueDay > c.closingDay ? m : addMonths(m, 1), c.dueDay);
/** Invoice a purchase falls in: on/before the closing date → that month's, after → next month's. */
export const cycleOf = (date: string, c: CardTerms) => (date <= closingDate(monthKey(date), c) ? monthKey(date) : addMonths(monthKey(date), 1));

/**
 * First match wins. `amountDue` already discounts payments booked on later invoices (they pay the oldest debt first).
 * A partially paid invoice is PARTIAL until its due date and OVERDUE after it, while something is still owed.
 */
export function invoiceStatus(i: { charged: Money; payments: Money; amountDue: Money; closingDate: string; dueDate: string }, today: string): InvoiceStatus {
  const closed = today > i.closingDate;
  if (D(i.amountDue).lte(0)) return closed || D(i.charged).gt(0) ? 'PAID' : 'OPEN';
  if (today > i.dueDate) return 'OVERDUE';
  if (D(i.payments).gt(0)) return 'PARTIAL';
  return closed ? 'CLOSED' : 'OPEN';
}

/**
 * Every invoice from `from` to `to` (YYYY-MM, inclusive; default: first invoice → the current or last active one). The chain starts at `firstMonth` (or the earliest entry),
 * where the initial debt enters as carried balance; what is left of an invoice carries into the next one.
 */
export function buildInvoices(card: CardTerms & { initialDebt: Money; firstMonth: string }, entries: readonly CardEntry[], range: { from?: string; to?: string }, today: string) {
  const purchases = new Map<string, Prisma.Decimal>();
  const payments = new Map<string, Prisma.Decimal>();
  const add = (map: Map<string, Prisma.Decimal>, m: string, v: Prisma.Decimal) => map.set(m, (map.get(m) ?? D()).plus(v));
  for (const e of entries) {
    if (e.kind === 'CARD_PAYMENT') add(payments, e.invoiceMonth ?? cycleOf(e.date, card), D(e.amount));
    else add(purchases, e.invoiceMonth ?? cycleOf(e.date, card), e.kind === 'EXPENSE' ? D(e.amount) : D(e.amount).neg());
  }
  const open = cycleOf(today, card);
  const active = [card.firstMonth, ...purchases.keys(), ...[...payments.keys()].filter((m) => m <= open)].sort(); // payments past the open month never stretch the default range
  const first = active[0];
  const from = range.from ?? first;
  const to = range.to ?? [active[active.length - 1], open, from].sort()[2];
  const last = [active[active.length - 1], to].sort()[1];

  const chain: { month: string; previous: Prisma.Decimal; purchases: Prisma.Decimal; payments: Prisma.Decimal; left: Prisma.Decimal }[] = [];
  let carried = D();
  for (let m = [first, from].sort()[0]; m <= last; m = addMonths(m, 1)) {
    if (m === first) carried = carried.plus(card.initialDebt);
    const row = { month: m, previous: carried, purchases: purchases.get(m) ?? D(), payments: payments.get(m) ?? D(), left: D() };
    row.left = row.previous.plus(row.purchases).minus(row.payments);
    carried = row.left;
    chain.push(row);
  }
  let laterPayments = D();
  const out = [];
  for (const r of chain.reverse()) {
    // ponytail: only later *payments* settle an older invoice; a later refund shows up as a lower carried balance instead.
    const amountDue = Prisma.Decimal.max(0, r.left.minus(laterPayments));
    laterPayments = laterPayments.plus(r.payments);
    if (r.month < from || r.month > to) continue;
    const closes = closingDate(r.month, card);
    const due = dueDate(r.month, card);
    const total = r.previous.plus(r.purchases);
    out.push({
      month: r.month,
      periodStart: addDays(closingDate(addMonths(r.month, -1), card), 1), periodEnd: closes, closingDate: closes, dueDate: due,
      previousBalance: r.previous.toFixed(2), purchases: r.purchases.toFixed(2), total: total.toFixed(2),
      payments: r.payments.toFixed(2), amountDue: amountDue.toFixed(2),
      status: invoiceStatus({ charged: total, payments: r.payments, amountDue, closingDate: closes, dueDate: due }, today),
    });
  }
  return out.reverse();
}

/** Current debt = initial debt + purchases − refunds − payments. */
export const cardDebt = (initialDebt: Money, entries: readonly Pick<CardEntry, 'kind' | 'amount'>[]): Prisma.Decimal =>
  entries.reduce((s, e) => (e.kind === 'EXPENSE' ? s.plus(e.amount) : s.minus(e.amount)), D(initialDebt));

/** What to pay next: the first unpaid invoice not yet past due, else the latest unpaid one (it carries all the older debt). */
export function nextDue(invoices: readonly { dueDate: string; amountDue: string }[], today: string) {
  const owing = invoices.filter((i) => D(i.amountDue).gt(0));
  const i = owing.find((x) => x.dueDate >= today) ?? owing[owing.length - 1];
  return i ? { date: i.dueDate, amount: i.amountDue } : null;
}
