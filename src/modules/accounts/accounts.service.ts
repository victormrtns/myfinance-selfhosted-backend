import type { Account } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { AppError, NotFoundError } from '../../shared/errors/index.js';
import { accountBalance } from './balance.js';
import type { z } from 'zod';
import type { createAccountSchema, updateAccountSchema } from './accounts.schema.js';

// ponytail: loads every transaction of the account(s) to sum them; a groupBy is the upgrade if this gets slow.
async function withBalances(rows: Account[]) {
  const ids = rows.map((a) => a.id);
  const txs = await prisma.transaction.findMany({
    where: { OR: [{ accountId: { in: ids } }, { toAccountId: { in: ids } }] },
    select: { accountId: true, toAccountId: true, kind: true, amount: true, reserveMove: { select: { kind: true } } },
  });
  const of = (id: string) => txs.flatMap((t) => [
    ...(t.accountId === id ? [{ ...t, reserveKind: t.reserveMove?.kind }] : []),
    ...(t.toAccountId === id ? [{ ...t, incoming: true }] : []),
  ]);
  return rows.map((a) => ({
    id: a.id, name: a.name, type: a.type, initialBalance: a.initialBalance.toFixed(2), archived: a.archived,
    balance: accountBalance(a.initialBalance, of(a.id)).toFixed(2),
  }));
}

/** Credit cards live in the same table but are not accounts for these routes (see modules/cards). */
const notCard = { type: { not: 'CREDIT_CARD' } } as const;

export async function getAccount(userId: string, id: string) {
  const a = await prisma.account.findFirst({ where: { id, userId, ...notCard } });
  if (!a) throw new NotFoundError('Account');
  return a;
}

export async function getCard(userId: string, id: string) {
  const c = await prisma.account.findFirst({ where: { id, userId, type: 'CREDIT_CARD' } });
  if (!c) throw new NotFoundError('Card');
  return c;
}

/** For new purchases: the card must be the user's and not archived. */
export async function usableCard(userId: string, id: string) {
  const c = await getCard(userId, id);
  if (c.archived) throw new AppError('Cartão arquivado não recebe compras', 409, 'CARD_ARCHIVED');
  return c;
}

/** For new entries: the account must be the user's and not archived. */
export async function usableAccount(userId: string, id: string) {
  const a = await getAccount(userId, id);
  if (a.archived) throw new AppError('Conta arquivada não recebe lançamentos', 409, 'ACCOUNT_ARCHIVED');
  return a;
}

export async function listAccounts(userId: string) {
  return withBalances(await prisma.account.findMany({ where: { userId, ...notCard }, orderBy: [{ archived: 'asc' }, { createdAt: 'asc' }] }));
}

export async function createAccount(userId: string, input: z.infer<typeof createAccountSchema>) {
  return (await withBalances([await prisma.account.create({ data: { userId, ...input } })]))[0];
}

export async function updateAccount(userId: string, id: string, input: z.infer<typeof updateAccountSchema>) {
  await getAccount(userId, id);
  return (await withBalances([await prisma.account.update({ where: { id }, data: input })]))[0];
}

export async function deleteAccount(userId: string, id: string) {
  await getAccount(userId, id);
  if (await prisma.transaction.count({ where: { OR: [{ accountId: id }, { toAccountId: id }] } })) {
    throw new AppError('A conta tem lançamentos; arquive-a', 409, 'ACCOUNT_HAS_TRANSACTIONS');
  }
  await prisma.account.delete({ where: { id } });
}
