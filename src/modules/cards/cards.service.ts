import { Prisma } from '../../generated/prisma/client.js';
import type { Account } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { AppError } from '../../shared/errors/index.js';
import { fromDbDate, toDbDate, todayLocal } from '../../shared/dates.js';
import { getCard, usableAccount } from '../accounts/accounts.service.js';
import { include, toDto } from '../transactions/transactions.service.js';
import { buildInvoices, cardDebt, cycleOf, nextDue, type CardEntry } from './invoices.js';
import type { z } from 'zod';
import type { createCardSchema, paymentSchema, updateCardSchema } from './cards.schema.js';

const zero = new Prisma.Decimal(0);
const terms = (c: Account) => ({ closingDay: c.closingDay!, dueDay: c.dueDay! });
/** Stored as a negative initial balance (0 − x, so zero never prints as "-0.00"). */
const initialDebt = (c: Account) => zero.minus(c.initialBalance);

/** Everything that moves a card's debt: its purchases/refunds (account = card) and its payments (card_id = card). */
// ponytail: loads every row of the card(s) on each read; aggregate per invoice in SQL if a card gets tens of thousands of rows.
async function entriesByCard(db: Prisma.TransactionClient, cardIds: string[]) {
  const rows = await db.transaction.findMany({
    where: { OR: [{ accountId: { in: cardIds } }, { cardId: { in: cardIds } }] },
    select: { accountId: true, cardId: true, kind: true, amount: true, date: true, invoiceMonth: true },
  });
  const by = new Map<string, CardEntry[]>(cardIds.map((id) => [id, []]));
  for (const t of rows) {
    by.get(t.cardId ?? t.accountId)!.push({ kind: t.kind as CardEntry['kind'], amount: t.amount, date: fromDbDate(t.date), invoiceMonth: t.invoiceMonth });
  }
  return by;
}

const invoicesOf = (c: Account, entries: CardEntry[], range: { from?: string; to?: string } = {}) => {
  const today = todayLocal();
  return buildInvoices({ ...terms(c), initialDebt: initialDebt(c), firstMonth: cycleOf(todayLocal(c.createdAt), terms(c)) }, entries, range, today);
};

const toCardDto = (c: Account, entries: CardEntry[]) => {
  const debt = cardDebt(initialDebt(c), entries);
  return {
    id: c.id, name: c.name, closingDay: c.closingDay!, dueDay: c.dueDay!, limit: c.creditLimit?.toFixed(2) ?? null,
    initialDebt: initialDebt(c).toFixed(2), archived: c.archived,
    currentDebt: debt.toFixed(2), availableLimit: c.creditLimit ? c.creditLimit.minus(debt).toFixed(2) : null,
  };
};
const cardDto = async (c: Account) => toCardDto(c, (await entriesByCard(prisma, [c.id])).get(c.id)!);

const cardRows = (userId: string) =>
  prisma.account.findMany({ where: { userId, type: 'CREDIT_CARD' }, orderBy: [{ archived: 'asc' }, { createdAt: 'asc' }] });

export async function listCards(userId: string) {
  const rows = await cardRows(userId);
  const entries = await entriesByCard(prisma, rows.map((c) => c.id));
  return rows.map((c) => toCardDto(c, entries.get(c.id)!));
}

const toData = ({ limit, initialDebt: debt, ...rest }: z.infer<typeof updateCardSchema>) => ({
  ...rest,
  ...(limit !== undefined && { creditLimit: limit }),
  ...(debt !== undefined && { initialBalance: zero.minus(debt) }),
});

export async function createCard(userId: string, input: z.infer<typeof createCardSchema>) {
  return cardDto(await prisma.account.create({ data: { userId, type: 'CREDIT_CARD', name: input.name, ...toData(input) } }));
}

/** Changing the closing day moves past purchases between invoices (they are derived, not stored). */
export async function updateCard(userId: string, id: string, input: z.infer<typeof updateCardSchema>) {
  await getCard(userId, id);
  return cardDto(await prisma.account.update({ where: { id }, data: toData(input) }));
}

export async function deleteCard(userId: string, id: string) {
  await getCard(userId, id);
  if (await prisma.transaction.count({ where: { OR: [{ accountId: id }, { cardId: id }] } })) {
    throw new AppError('O cartão tem compras ou pagamentos; arquive-o', 409, 'CARD_HAS_TRANSACTIONS');
  }
  await prisma.account.delete({ where: { id } });
}

/** Default range: from the card's first invoice to the current one (or the last with activity). */
export async function listInvoices(userId: string, cardId: string, range: { from?: string; to?: string }) {
  const c = await getCard(userId, cardId);
  return invoicesOf(c, (await entriesByCard(prisma, [c.id])).get(c.id)!, range);
}

/** One invoice plus its lines: purchases/refunds of the cycle and the payments booked on it. */
export async function getInvoice(userId: string, cardId: string, month: string) {
  const c = await getCard(userId, cardId);
  const rows = await prisma.transaction.findMany({
    where: { OR: [{ accountId: cardId }, { cardId }] }, include, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
  });
  const entries = (await entriesByCard(prisma, [cardId])).get(cardId)!;
  const [invoice] = invoicesOf(c, entries, { from: month, to: month });
  return { ...invoice, cardId, cardName: c.name, items: rows.map(toDto).filter((t) => t.invoiceMonth === month) };
}

/** Serializes payments of one card: the amount-due check and the insert can't interleave (row lock, READ COMMITTED). */
const lockCard = (tx: Prisma.TransactionClient, id: string) => tx.$executeRaw`SELECT 1 FROM accounts WHERE id = ${id}::uuid FOR UPDATE`;

/**
 * One CARD_PAYMENT row: it leaves the paying account (account_id) and lowers the card debt (card_id).
 * Being a single row, undoing it is DELETE /transactions/:id — both sides go together.
 * Overpaying is rejected: at most what the invoice still owes, and never more than the card's whole debt.
 */
export async function payInvoice(userId: string, cardId: string, month: string, input: z.infer<typeof paymentSchema>) {
  await getCard(userId, cardId);
  await usableAccount(userId, input.fromAccountId);
  return prisma.$transaction(async (tx) => {
    await lockCard(tx, cardId);
    const c = await tx.account.findUniqueOrThrow({ where: { id: cardId } });
    const entries = (await entriesByCard(tx, [cardId])).get(cardId)!;
    if (month > cycleOf(todayLocal(), terms(c))) throw new AppError('Essa fatura ainda não existe.', 422, 'INVOICE_IN_FUTURE');
    const [invoice] = invoicesOf(c, entries, { from: month, to: month });
    const max = Prisma.Decimal.min(invoice.amountDue, Prisma.Decimal.max(0, cardDebt(initialDebt(c), entries)));
    if (max.lt(input.amount)) throw new AppError(`O pagamento passa do que falta pagar (R$ ${max.toNumber().toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`, 422, 'PAYMENT_EXCEEDS_DUE');
    const t = await tx.transaction.create({
      data: {
        userId, accountId: input.fromAccountId, cardId, invoiceMonth: month, kind: 'CARD_PAYMENT', amount: input.amount,
        date: toDbDate(input.date), description: `Fatura ${c.name}`, note: input.note ?? null,
      },
      include,
    });
    return toDto(t);
  });
}

/** FIN-10. Archived cards stay while they still owe something. */
export async function debts(userId: string) {
  const rows = await cardRows(userId);
  const entries = await entriesByCard(prisma, rows.map((c) => c.id));
  const today = todayLocal();
  const cards = rows.map((c) => {
    const dto = toCardDto(c, entries.get(c.id)!);
    return {
      cardId: c.id, name: c.name, archived: c.archived, initialDebt: dto.initialDebt, currentDebt: dto.currentDebt,
      nextDue: nextDue(invoicesOf(c, entries.get(c.id)!), today),
    };
  }).filter((c) => !c.archived || Number(c.currentDebt) !== 0);
  return { total: cards.reduce((s, c) => s.plus(c.currentDebt), zero).toFixed(2), cards };
}
