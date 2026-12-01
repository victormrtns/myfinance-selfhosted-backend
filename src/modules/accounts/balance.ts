import { Prisma } from '../../generated/prisma/client.js';
import type { ReserveMoveKind, TxKind } from '../../generated/prisma/client.js';

export type Money = string | number | Prisma.Decimal;
export type BalanceTx = { kind: TxKind; amount: Money; reserveKind?: ReserveMoveKind | null };

/** Signed effect on the account: RESERVE takes its sign from the move (deposit leaves, withdrawal comes back). */
export const signedAmount = (t: BalanceTx): Prisma.Decimal => {
  const a = new Prisma.Decimal(t.amount);
  const plus = t.kind === 'INCOME' || (t.kind === 'RESERVE' && t.reserveKind === 'WITHDRAW');
  return plus ? a : a.neg();
};

export const accountBalance = (initial: Money, txs: readonly BalanceTx[]): Prisma.Decimal =>
  txs.reduce((sum, t) => sum.plus(signedAmount(t)), new Prisma.Decimal(initial));
