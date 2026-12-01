import type { Account } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { AppError, NotFoundError } from '../../shared/errors/index.js';
import { accountBalance } from './balance.js';
import type { z } from 'zod';
import type { createAccountSchema, updateAccountSchema } from './accounts.schema.js';

// ponytail: loads every transaction of the account(s) to sum them; a groupBy is the upgrade if this gets slow.
async function withBalances(rows: Account[]) {
  const txs = await prisma.transaction.findMany({
    where: { accountId: { in: rows.map((a) => a.id) } },
    select: { accountId: true, kind: true, amount: true, reserveMove: { select: { kind: true } } },
  });
  return rows.map((a) => ({
    id: a.id, name: a.name, type: a.type, initialBalance: a.initialBalance.toFixed(2), archived: a.archived,
    balance: accountBalance(a.initialBalance, txs.filter((t) => t.accountId === a.id).map((t) => ({ ...t, reserveKind: t.reserveMove?.kind }))).toFixed(2),
  }));
}

export async function getAccount(userId: string, id: string) {
  const a = await prisma.account.findFirst({ where: { id, userId } });
  if (!a) throw new NotFoundError('Account');
  return a;
}

/** For new entries: the account must be the user's and not archived. */
export async function usableAccount(userId: string, id: string) {
  const a = await getAccount(userId, id);
  if (a.archived) throw new AppError('Conta arquivada não recebe lançamentos', 409, 'ACCOUNT_ARCHIVED');
  return a;
}

export async function listAccounts(userId: string) {
  return withBalances(await prisma.account.findMany({ where: { userId }, orderBy: [{ archived: 'asc' }, { createdAt: 'asc' }] }));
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
  if (await prisma.transaction.count({ where: { accountId: id } })) {
    throw new AppError('A conta tem lançamentos; arquive-a', 409, 'ACCOUNT_HAS_TRANSACTIONS');
  }
  await prisma.account.delete({ where: { id } });
}
