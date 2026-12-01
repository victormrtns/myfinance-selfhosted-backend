import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { AppError, BadRequestError, NotFoundError } from '../../shared/errors/index.js';
import { addDays, fromDbDate, monthKey, toDbDate, todayLocal } from '../../shared/dates.js';
import { usableAccount, usableCard } from '../accounts/accounts.service.js';
import { cycleOf } from '../cards/invoices.js';
import { getCategory } from '../categories/categories.service.js';
import { addMove, deleteMove } from '../reserves/reserves.service.js';
import { monthSummary, positiveMonthsStreak } from './summary.js';
import type { z } from 'zod';
import type { createTxSchema, listTxQuery, updateTxSchema } from './transactions.schema.js';

export const include = {
  account: { select: { name: true, type: true, closingDay: true, dueDay: true } },
  card: { select: { name: true } },
  toAccount: { select: { name: true } },
  category: { select: { id: true, name: true, color: true } },
  reserveMove: { select: { kind: true } },
} as const;
type Row = Prisma.TransactionGetPayload<{ include: typeof include }>;

/**
 * A card purchase/refund is stored with the card as its account; the DTO shows it as cardId instead.
 * A CARD_PAYMENT has both: accountId = paying account, cardId = card.
 * A TRANSFER is one row: accountId = origin, toAccountId = destination.
 */
export const toDto = (t: Row) => {
  const onCard = t.account.type === 'CREDIT_CARD';
  return {
    id: t.id, accountId: onCard ? null : t.accountId, accountName: onCard ? null : t.account.name,
    cardId: onCard ? t.accountId : t.cardId, cardName: onCard ? t.account.name : t.card?.name ?? null,
    invoiceMonth: onCard ? cycleOf(fromDbDate(t.date), { closingDay: t.account.closingDay!, dueDay: t.account.dueDay! }) : t.invoiceMonth,
    categoryId: t.categoryId, categoryName: t.category?.name ?? null, categoryColor: t.category?.color ?? null,
    kind: t.kind, amount: t.amount.toFixed(2), date: fromDbDate(t.date), description: t.description, note: t.note,
    reserveMoveId: t.reserveMoveId, reserveKind: t.reserveMove?.kind ?? null,
    toAccountId: t.toAccountId, toAccountName: t.toAccount?.name ?? null,
  };
};

/** [first day, first day of next month) */
const monthRange = (m: string) => ({ gte: toDbDate(`${m}-01`), lt: toDbDate(`${monthKey(addDays(`${m}-28`, 4))}-01`) });

async function getTx(userId: string, id: string) {
  const t = await prisma.transaction.findFirst({ where: { id, userId }, include: { ...include, reserveMove: true } });
  if (!t) throw new NotFoundError('Transaction');
  return t;
}

async function assertCategory(userId: string, categoryId: string | null | undefined, kind: string, checkArchived = true) {
  if (!categoryId) return;
  const c = await getCategory(userId, categoryId);
  if (checkArchived && c.archived) throw new AppError('Categoria arquivada', 409, 'CATEGORY_ARCHIVED');
  if (c.kind !== kind) throw new BadRequestError('A categoria não é do mesmo tipo do lançamento');
}

export async function listTransactions(userId: string, q: z.infer<typeof listTxQuery>) {
  const rows = await prisma.transaction.findMany({
    where: {
      userId, categoryId: q.categoryId, kind: q.kind, ...(q.month && { date: monthRange(q.month) }),
      ...(q.accountId && { OR: [{ accountId: q.accountId }, { toAccountId: q.accountId }] }), // + transfers into it
      ...(q.cardId && { OR: [{ accountId: q.cardId }, { cardId: q.cardId }] }), // purchases/refunds + payments
    },
    include, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
  });
  return rows.map(toDto);
}

export async function createTransaction(userId: string, input: z.infer<typeof createTxSchema>) {
  if (input.kind === 'RESERVE') {
    // Same path as POST /reserves/:id/moves: the move owns the transaction.
    const m = await addMove(userId, input.reserveId!, {
      date: input.date, kind: input.reserveKind!, amount: input.amount, note: input.note, accountId: input.accountId!, description: input.description,
    });
    const t = await prisma.transaction.findUniqueOrThrow({ where: { id: m.transactionId! }, include });
    return { ...toDto(t), milestone: m.milestone };
  }
  const target = input.cardId ? await usableCard(userId, input.cardId) : await usableAccount(userId, input.accountId!);
  if (input.toAccountId) await usableAccount(userId, input.toAccountId);
  await assertCategory(userId, input.categoryId, input.kind);
  const t = await prisma.transaction.create({
    data: {
      userId, accountId: target.id, categoryId: input.categoryId ?? null, kind: input.kind, amount: input.amount,
      date: toDbDate(input.date), description: input.description ?? 'Transferência', note: input.note ?? null,
      toAccountId: input.toAccountId ?? null,
    },
    include,
  });
  return toDto(t);
}

export async function updateTransaction(userId: string, id: string, input: z.infer<typeof updateTxSchema>) {
  const cur = await getTx(userId, id);
  if (cur.kind === 'RESERVE') throw new AppError('Edite pela reserva: apague e lance de novo', 409, 'EDIT_IN_RESERVE');
  if (cur.kind === 'CARD_PAYMENT') throw new AppError('Pagamento de fatura não é editável: apague e pague de novo', 409, 'EDIT_CARD_PAYMENT');
  if (cur.kind === 'TRANSFER') {
    if (input.kind || input.cardId || input.categoryId) throw new BadRequestError('Transferência só muda contas, valor, data, descrição e nota');
    if ((input.accountId ?? cur.accountId) === (input.toAccountId ?? cur.toAccountId)) throw new BadRequestError('Origem e destino devem ser contas diferentes');
    if (input.toAccountId && input.toAccountId !== cur.toAccountId) await usableAccount(userId, input.toAccountId);
  } else if (input.toAccountId) throw new BadRequestError('Só para transferência');
  if (input.accountId && input.accountId !== cur.accountId) await usableAccount(userId, input.accountId);
  if (input.cardId && input.cardId !== cur.accountId) await usableCard(userId, input.cardId);
  await assertCategory(userId, input.categoryId !== undefined ? input.categoryId : cur.categoryId, input.kind ?? cur.kind, input.categoryId != null && input.categoryId !== cur.categoryId); // keep editing old rows of a since-archived category
  const { date, cardId, ...rest } = input;
  const t = await prisma.transaction.update({
    where: { id }, data: { ...rest, ...(cardId && { accountId: cardId }), ...(date && { date: toDbDate(date) }) }, include,
  });
  return toDto(t);
}

export async function deleteTransaction(userId: string, id: string) {
  const t = await getTx(userId, id);
  if (t.reserveMove) return deleteMove(userId, t.reserveMove.reserveId, t.reserveMove.id); // cascades to this row
  await prisma.transaction.delete({ where: { id } });
}

export async function summary(userId: string, month = monthKey(todayLocal())) {
  const [rows, history] = await Promise.all([
    prisma.transaction.findMany({ where: { userId, date: monthRange(month) }, include }),
    // Streak: income − expense per month, up to the queried one.
    prisma.transaction.findMany({
      where: { userId, kind: { in: ['INCOME', 'EXPENSE'] }, date: { lt: monthRange(month).lt } },
      select: { kind: true, amount: true, date: true },
    }),
  ]);
  const nets = new Map<string, Prisma.Decimal>();
  for (const t of history) {
    const m = monthKey(fromDbDate(t.date));
    const signed = t.kind === 'INCOME' ? t.amount : t.amount.neg();
    nets.set(m, nets.has(m) ? nets.get(m)!.plus(signed) : signed);
  }
  return {
    ...monthSummary(rows.map((t) => ({ kind: t.kind, amount: t.amount, reserveKind: t.reserveMove?.kind, category: t.category }))),
    positiveMonthsStreak: positiveMonthsStreak(nets, month, todayLocal()),
  };
}
