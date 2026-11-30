import type { Prisma, Reserve, ReserveMove } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { AppError, NotFoundError } from '../../shared/errors/index.js';
import { fromDbDate, toDbDate } from '../../shared/dates.js';
import { sumMoves } from './balance.js';
import type { z } from 'zod';
import type { createMoveSchema } from './reserves.schema.js';

const toReserveDto = (r: Reserve, balance: Prisma.Decimal) => ({
  id: r.id, name: r.name, currency: r.currency, goalId: r.countsTowardGoalId, balance: balance.toFixed(2),
});
const toMoveDto = (m: ReserveMove) => ({ id: m.id, date: fromDbDate(m.date), kind: m.kind, amount: m.amount.toFixed(2), note: m.note });
const insufficient = (msg: string) => new AppError(msg, 409, 'INSUFFICIENT_BALANCE');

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
  const rows = await prisma.reserveMove.findMany({ where: { reserveId }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] });
  return rows.map(toMoveDto);
}

// ponytail: checks the final balance only; a back-dated withdrawal can dip an old day below zero. Fine for one person.
export async function addMove(userId: string, reserveId: string, input: z.infer<typeof createMoveSchema>) {
  await getReserve(userId, reserveId);
  return prisma.$transaction(async (tx) => {
    if (input.kind === 'WITHDRAW' && (await sumMoves(tx, { reserveId })).lessThan(input.amount)) {
      throw insufficient('Saldo insuficiente na reserva');
    }
    const m = await tx.reserveMove.create({
      data: { reserveId, date: toDbDate(input.date), kind: input.kind, amount: input.amount, note: input.note ?? null },
    });
    return toMoveDto(m);
  }, { isolationLevel: 'Serializable' });
}

export async function deleteMove(userId: string, reserveId: string, moveId: string) {
  await getReserve(userId, reserveId);
  await prisma.$transaction(async (tx) => {
    const m = await tx.reserveMove.findFirst({ where: { id: moveId, reserveId } });
    if (!m) throw new NotFoundError('Move');
    if (m.kind === 'DEPOSIT' && (await sumMoves(tx, { reserveId })).lessThan(m.amount)) {
      throw insufficient('Apagar este depósito deixaria o saldo negativo');
    }
    await tx.reserveMove.delete({ where: { id: moveId } });
  }, { isolationLevel: 'Serializable' });
}
