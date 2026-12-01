import { Prisma } from '../../generated/prisma/client.js';
import type { ReserveMoveKind, TxKind } from '../../generated/prisma/client.js';

export type Money = string | number | Prisma.Decimal;
/** `incoming`: a TRANSFER seen from its destination account (it leaves the origin, arrives at the destination). */
export type BalanceTx = { kind: TxKind; amount: Money; reserveKind?: ReserveMoveKind | null; incoming?: boolean };

/**
 * Signed effect on the account: RESERVE takes its sign from the move (deposit leaves, withdrawal comes back).
 * An euro buy (FX_BUY) paid from the account leaves it in BRL: its transaction amount is the move's brlAmount.
 */
export const signedAmount = (t: BalanceTx): Prisma.Decimal => {
  const a = new Prisma.Decimal(t.amount);
  if (t.kind === 'INCOME' || (t.kind === 'TRANSFER' && t.incoming)) return a;
  if (t.kind === 'RESERVE') return t.reserveKind === 'WITHDRAW' ? a : a.neg(); // DEPOSIT and FX_BUY leave
  return a.neg();
};

export const accountBalance = (initial: Money, txs: readonly BalanceTx[]): Prisma.Decimal =>
  txs.reduce((sum, t) => sum.plus(signedAmount(t)), new Prisma.Decimal(initial));
