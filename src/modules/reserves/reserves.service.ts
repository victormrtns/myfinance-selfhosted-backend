import type { Prisma, Reserve, ReserveMove } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { AppError, NotFoundError } from '../../shared/errors/index.js';
import { fromDbDate, toDbDate } from '../../shared/dates.js';
import { usableAccount } from '../accounts/accounts.service.js';
import { sumMoves } from './balance.js';
import { crossedMilestone, goesNegativeFrom } from './rules.js';
import type { z } from 'zod';
import type { createMoveSchema } from './reserves.schema.js';

const toReserveDto = (r: Reserve, balance: Prisma.Decimal) => ({
  id: r.id, name: r.name, currency: r.currency, goalId: r.countsTowardGoalId, balance: balance.toFixed(2),
});
const toMoveDto = (m: ReserveMove, accountId: string | null) => ({
  id: m.id, date: fromDbDate(m.date), kind: m.kind, amount: m.amount.toFixed(2), note: m.note, accountId,
});
const negative = (msg: string) => new AppError(msg, 422, 'RESERVE_NEGATIVE');

export async function listReserves(userId: string) {
  const rows = await prisma.reserve.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
  return Promise.all(rows.map(async (r) => toReserveDto(r, await sumMoves(prisma, { reserveId: r.id }))));
}

async function getReserve(userId: string, id: string) {
  const r = await prisma.reserve.findFirst({ where: { id, userId } });
  if (!r) throw new NotFoundError('Reserve');
  return r;
}

export async function listMoves(userId: string, reserveId: string) {
  await getReserve(userId, reserveId);
  const rows = await prisma.reserveMove.findMany({
    where: { reserveId }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], include: { transaction: { select: { accountId: true } } },
  });
  return rows.map((m) => toMoveDto(m, m.transaction?.accountId ?? null));
}

const otherMoves = async (tx: Prisma.TransactionClient, reserveId: string, exceptId?: string) =>
  (await tx.reserveMove.findMany({ where: { reserveId, ...(exceptId && { id: { not: exceptId } }) } }))
    .map((m) => ({ date: fromDbDate(m.date), kind: m.kind, amount: m.amount }));

/** Serializes every write to one reserve: the balance check and the insert can't interleave (row lock, READ COMMITTED). */
const lockReserve = (tx: Prisma.TransactionClient, id: string) => tx.$executeRaw`SELECT 1 FROM reserves WHERE id = ${id}::uuid FOR UPDATE`;

export type MoveInput = z.infer<typeof createMoveSchema> & { description?: string };

/**
 * The only way a reserve move is created (from /reserves/:id/moves or /transactions kind=RESERVE).
 * With an account, its RESERVE transaction is written in the same DB transaction.
 */
export async function addMove(userId: string, reserveId: string, input: MoveInput) {
  const reserve = await getReserve(userId, reserveId);
  if (input.accountId) await usableAccount(userId, input.accountId);
  return prisma.$transaction(async (tx) => {
    await lockReserve(tx, reserveId);
    if (input.kind === 'WITHDRAW') {
      const moves = [...(await otherMoves(tx, reserveId)), { date: input.date, kind: input.kind, amount: input.amount }];
      if (goesNegativeFrom(moves, input.date)) throw negative('A reserva ficaria negativa a partir dessa data');
    }
    const goal = input.kind === 'DEPOSIT' && reserve.currency === 'BRL' && reserve.countsTowardGoalId
      ? await tx.goal.findUnique({ where: { id: reserve.countsTowardGoalId } }) : null;
    const before = goal ? await sumMoves(tx, { reserve: { countsTowardGoalId: goal.id, currency: 'BRL' } }) : null;

    const m = await tx.reserveMove.create({
      data: { reserveId, date: toDbDate(input.date), kind: input.kind, amount: input.amount, note: input.note ?? null },
    });
    const t = input.accountId
      ? await tx.transaction.create({
        data: {
          userId, accountId: input.accountId, kind: 'RESERVE', amount: input.amount, date: m.date,
          description: input.description ?? reserve.name, note: m.note, reserveMoveId: m.id,
        },
      })
      : null;
    const milestone = goal && before ? crossedMilestone(before, before.plus(input.amount), goal.target) : null;
    return { ...toMoveDto(m, t?.accountId ?? null), transactionId: t?.id ?? null, milestone };
  });
}

/** Deleting the move also deletes its RESERVE transaction (FK cascade). */
export async function deleteMove(userId: string, reserveId: string, moveId: string) {
  await getReserve(userId, reserveId);
  await prisma.$transaction(async (tx) => {
    await lockReserve(tx, reserveId);
    const m = await tx.reserveMove.findFirst({ where: { id: moveId, reserveId } });
    if (!m) throw new NotFoundError('Move');
    if (m.kind === 'DEPOSIT' && goesNegativeFrom(await otherMoves(tx, reserveId, moveId), fromDbDate(m.date))) {
      throw negative('Apagar este depósito deixaria a reserva negativa');
    }
    await tx.reserveMove.delete({ where: { id: moveId } });
  });
}
