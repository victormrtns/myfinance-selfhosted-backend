import { fromDbDate, monthKey, toDbDate } from '../../shared/dates.js';
import { addMonths, cycleOf, dueDate } from '../cards/invoices.js';

/** What `bookingMonth` needs from a row: select `account: { select: bookingAccount }` alongside date and invoiceMonth. */
export const bookingAccount = { type: true, closingDay: true, dueDay: true } as const;
export type Bookable = {
  date: Date | string; invoiceMonth?: string | null;
  account: { type: string; closingDay: number | null; dueDay: number | null };
};

/**
 * The month a transaction counts in for every stat (summary, budget, reports, contributions, medals).
 * A row on a credit card (purchase, refund, installment) counts in the month its invoice is due; everything else in the month of its date.
 */
export function bookingMonth(t: Bookable): string {
  const date = typeof t.date === 'string' ? t.date : fromDbDate(t.date);
  const { type, closingDay, dueDay } = t.account;
  if (type !== 'CREDIT_CARD' || closingDay == null || dueDay == null) return monthKey(date);
  const card = { closingDay, dueDay };
  return monthKey(dueDate(t.invoiceMonth ?? cycleOf(date, card), card));
}

/**
 * Date filter that catches every row booked in months `from`..`to`: a card row is booked 0–2 months after its date's month
 * (next invoice + due the month after; an installment's date moves with its invoice). Filter the result with `bookingMonth`.
 * ponytail: assumes booking ≤ date month + 2; widen the window if invoiceMonth ever drifts further from the date.
 */
export const bookingWindow = (from: string, to = from) => ({ gte: toDbDate(`${addMonths(from, -2)}-01`), lt: toDbDate(`${addMonths(to, 1)}-01`) });
