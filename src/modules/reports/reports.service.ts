import { prisma } from '../../shared/db/prisma.js';
import { addDays, fromDbDate, monthKey, toDbDate, todayLocal } from '../../shared/dates.js';
import { monthlyReport, monthsEndingAt } from './reports.js';

/** Income, expenses, balance and spend by category of `month`, plus the 6 months ending at it. See reports.ts for what counts. */
export async function getMonthlyReport(userId: string, month = monthKey(todayLocal())) {
  const months = monthsEndingAt(month);
  const end = toDbDate(`${monthKey(addDays(`${month}-28`, 4))}-01`);
  const rows = await prisma.transaction.findMany({
    where: {
      userId, kind: { in: ['INCOME', 'EXPENSE'] },
      // An installment's invoice month may differ from its date's month: fetch by either, bucket by invoiceMonth ?? date.
      OR: [{ date: { gte: toDbDate(`${months[0]}-01`), lt: end } }, { invoiceMonth: { in: months } }],
    },
    select: { kind: true, amount: true, date: true, invoiceMonth: true, category: { select: { id: true, name: true, color: true } } },
  });
  return monthlyReport(rows.map((t) => ({
    kind: t.kind as 'INCOME' | 'EXPENSE', amount: t.amount, category: t.category, month: t.invoiceMonth ?? monthKey(fromDbDate(t.date)),
  })), month);
}
