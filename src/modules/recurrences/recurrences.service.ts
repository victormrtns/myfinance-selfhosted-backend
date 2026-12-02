import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { NotFoundError } from '../../shared/errors/index.js';
import { addDays, fromDbDate, monthKey, toDbDate, todayLocal } from '../../shared/dates.js';
import { usableAccount, usableCard } from '../accounts/accounts.service.js';
import { addMonths, dayIn } from '../cards/invoices.js';
import { assertCategory } from '../transactions/transactions.service.js';
import type { z } from 'zod';
import type { createRecurrenceSchema, updateRecurrenceSchema } from './recurrences.schema.js';

const include = { account: { select: { name: true, type: true } }, category: { select: { name: true, color: true } } } as const;
type Row = Prisma.RecurrenceGetPayload<{ include: typeof include }>;
type Rule = { frequency: 'MONTHLY' | 'WEEKLY'; startDate: Date };

/** The occurrence after `d`: +7 days, or the start day of the next month (clamped: 31 → 28/29/30). */
export const nextOccurrence = (r: Rule, d: string) =>
  r.frequency === 'WEEKLY' ? addDays(d, 7) : dayIn(addMonths(monthKey(d), 1), Number(fromDbDate(r.startDate).slice(8)));

const toDto = (r: Row) => {
  const onCard = r.account.type === 'CREDIT_CARD';
  return {
    id: r.id, accountId: onCard ? null : r.accountId, cardId: onCard ? r.accountId : null, accountName: r.account.name,
    categoryId: r.categoryId, categoryName: r.category?.name ?? null, categoryColor: r.category?.color ?? null,
    kind: r.kind, amount: r.amount.toFixed(2), description: r.description, note: r.note, frequency: r.frequency,
    startDate: fromDbDate(r.startDate), endDate: r.endDate && fromDbDate(r.endDate), nextDate: r.nextDate && fromDbDate(r.nextDate), paused: r.paused,
  };
};

async function getRule(userId: string, id: string) {
  const r = await prisma.recurrence.findFirst({ where: { id, userId }, include });
  if (!r) throw new NotFoundError('Recurrence');
  return r;
}

/**
 * Posts every occurrence of one rule due up to `today` and moves nextDate on. The row lock serializes parallel runs;
 * the unique (recurrence_id, recurrence_date) is the backstop. A posted row deleted by hand never comes back (nextDate moved past it).
 */
async function runRule(id: string, today: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM recurrences WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.recurrence.findUnique({ where: { id } });
    if (!r || r.paused || !r.nextDate) return 0;
    const end = r.endDate && fromDbDate(r.endDate);
    const dates: string[] = [];
    let d: string | null = fromDbDate(r.nextDate);
    for (; d && d <= today; d = nextOccurrence(r, d)) {
      if (end && d > end) { d = null; break; }
      dates.push(d);
    }
    if (d && end && d > end) d = null;
    const { count } = await tx.transaction.createMany({
      data: dates.map((x) => ({
        userId: r.userId, accountId: r.accountId, categoryId: r.categoryId, kind: r.kind, amount: r.amount,
        date: toDbDate(x), description: r.description, note: r.note, recurrenceId: r.id, recurrenceDate: toDbDate(x),
      })),
      skipDuplicates: true,
    });
    await tx.recurrence.update({ where: { id }, data: { nextDate: d && toDbDate(d) } });
    return count;
  });
}

/** Posts what is due for one user (on opening the app) or everyone (daily cron). Returns how many transactions were created. */
export async function runDue(userId?: string, today = todayLocal()) {
  const rules = await prisma.recurrence.findMany({
    where: { userId, paused: false, nextDate: { lte: toDbDate(today) } }, select: { id: true }, orderBy: { id: 'asc' },
  });
  let posted = 0;
  for (const r of rules) posted += await runRule(r.id, today);
  return posted;
}

export async function listRecurrences(userId: string) {
  return (await prisma.recurrence.findMany({ where: { userId }, include, orderBy: [{ paused: 'asc' }, { createdAt: 'asc' }] })).map(toDto);
}

export async function createRecurrence(userId: string, input: z.infer<typeof createRecurrenceSchema>) {
  const target = input.cardId ? await usableCard(userId, input.cardId) : await usableAccount(userId, input.accountId!);
  await assertCategory(userId, input.categoryId, input.kind);
  const start = input.startDate ?? todayLocal();
  const r = await prisma.recurrence.create({
    data: {
      userId, accountId: target.id, categoryId: input.categoryId ?? null, kind: input.kind, amount: input.amount, description: input.description,
      note: input.note ?? null, frequency: input.frequency, startDate: toDbDate(start), endDate: input.endDate ? toDbDate(input.endDate) : null,
      nextDate: input.endDate && input.endDate < start ? null : toDbDate(start),
    },
  });
  await runRule(r.id, todayLocal());
  return toDto(await getRule(userId, r.id));
}

/** Changes the rule only: transactions already posted stay as they are. Resuming skips the occurrences missed while paused. */
export async function updateRecurrence(userId: string, id: string, input: z.infer<typeof updateRecurrenceSchema>) {
  const cur = await getRule(userId, id);
  await assertCategory(userId, input.categoryId !== undefined ? input.categoryId : cur.categoryId, cur.kind, input.categoryId != null && input.categoryId !== cur.categoryId);
  let nextDate = cur.nextDate && fromDbDate(cur.nextDate);
  if (input.paused === false && cur.paused && nextDate) {
    const today = todayLocal();
    while (nextDate < today) nextDate = nextOccurrence(cur, nextDate);
    if (cur.endDate && nextDate > fromDbDate(cur.endDate)) nextDate = null;
  }
  await prisma.recurrence.update({ where: { id }, data: { ...input, nextDate: nextDate && toDbDate(nextDate) } });
  await runRule(id, todayLocal());
  return toDto(await getRule(userId, id));
}

/** Posted transactions stay (their recurrence link becomes null). */
export async function deleteRecurrence(userId: string, id: string) {
  await getRule(userId, id);
  await prisma.recurrence.delete({ where: { id } });
}
