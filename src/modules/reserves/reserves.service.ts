import { Prisma } from '../../generated/prisma/client.js';
import type { Reserve, ReserveMove } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { AppError, NotFoundError } from '../../shared/errors/index.js';
import { fromDbDate, toDbDate, todayLocal } from '../../shared/dates.js';
import { usableAccount } from '../accounts/accounts.service.js';
import { getGoalByKind } from '../goals/goals.service.js';
import { eurRate, goalReserveValue, hasEuros, sumMoves } from './balance.js';
import { fxSummary, monthlyDepositStreak } from './fx.js';
import { crossedMilestone, goesNegativeFrom } from './rules.js';
import type { z } from 'zod';
import type { createMoveSchema, fxBuySchema } from './reserves.schema.js';

const toReserveDto = (r: Reserve, balance: Prisma.Decimal) => ({
  id: r.id, name: r.name, currency: r.currency, goalId: r.countsTowardGoalId, balance: balance.toFixed(2),
});
/** `pairedMoveId`: on an FX_BUY paid from a BRL reserve, its WITHDRAW there; on that WITHDRAW, the FX_BUY. */
const toMoveDto = (m: ReserveMove, accountId: string | null, pairedById: string | null = null) => ({
  id: m.id, date: fromDbDate(m.date), kind: m.kind, amount: m.amount.toFixed(2), note: m.note, accountId,
  brlAmount: m.brlAmount?.toFixed(2) ?? null, rate: m.rate?.toFixed(6) ?? null, pairedMoveId: m.pairedMoveId ?? pairedById,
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
    where: { reserveId }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], include: { transaction: { select: { accountId: true } }, pairedBy: { select: { id: true } } },
  });
  return rows.map((m) => toMoveDto(m, m.transaction?.accountId ?? null, m.pairedBy?.id ?? null));
}

const otherMoves = async (tx: Prisma.TransactionClient, reserveId: string, exceptId?: string) =>
  (await tx.reserveMove.findMany({ where: { reserveId, ...(exceptId && { id: { not: exceptId } }) } }))
    .map((m) => ({ date: fromDbDate(m.date), kind: m.kind, amount: m.amount }));

/** Serializes every write to one reserve: the balance check and the insert can't interleave (row lock, READ COMMITTED). */
const lockReserve = (tx: Prisma.TransactionClient, id: string) => tx.$executeRaw`SELECT 1 FROM reserves WHERE id = ${id}::uuid FOR UPDATE`;
/** Two reserves (euro buy from the BRL reserve): always locked in id order, so two such writes can't deadlock. */
const lockReserves = (tx: Prisma.TransactionClient, ids: (string | null | undefined)[]) =>
  tx.$executeRaw`SELECT 1 FROM reserves WHERE id = ANY(${[...new Set(ids.filter(Boolean))]}::uuid[]) ORDER BY id FOR UPDATE`;
/** Today's quote for the milestone math, fetched (outside the DB transaction) only when the goal holds euros. */
const milestoneQuote = async (goalId: string | null) => (goalId && (await hasEuros(goalId)) ? eurRate() : null);

export type MoveInput = z.infer<typeof createMoveSchema> & { description?: string };

/**
 * The only way a reserve move is created (from /reserves/:id/moves or /transactions kind=RESERVE).
 * With an account, its RESERVE transaction is written in the same DB transaction.
 */
export async function addMove(userId: string, reserveId: string, input: MoveInput) {
  const reserve = await getReserve(userId, reserveId);
  if (input.accountId && reserve.currency !== 'BRL') {
    throw new AppError('Reserva em euro não sai de conta direto: use "Comprar euro"', 409, 'RESERVE_NOT_BRL');
  }
  if (input.accountId) await usableAccount(userId, input.accountId);
  const quote = input.kind === 'DEPOSIT' ? await milestoneQuote(reserve.countsTowardGoalId) : null;
  return prisma.$transaction(async (tx) => {
    await lockReserve(tx, reserveId);
    if (input.kind === 'WITHDRAW') {
      const moves = [...(await otherMoves(tx, reserveId)), { date: input.date, kind: input.kind, amount: input.amount }];
      if (goesNegativeFrom(moves, input.date)) throw negative('A reserva ficaria negativa a partir dessa data');
    }
    // Milestones count the whole goal: BRL reserves + EUR reserves at today's quote (only BRL if there is none).
    const goal = input.kind === 'DEPOSIT' && reserve.countsTowardGoalId
      ? await tx.goal.findUnique({ where: { id: reserve.countsTowardGoalId } }) : null;
    const before = goal ? (await goalReserveValue(tx, goal.id, undefined, quote)).total : null;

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
    const milestone = goal && before ? crossedMilestone(before, (await goalReserveValue(tx, goal.id, undefined, quote)).total, goal.target) : null;
    return { ...toMoveDto(m, t?.accountId ?? null), transactionId: t?.id ?? null, milestone };
  });
}

/**
 * Deleting the move also deletes its RESERVE transaction (FK cascade). Deleting an euro buy paid from the BRL reserve
 * also deletes that WITHDRAW; the WITHDRAW alone can't be deleted (409 FX_PAIRED), so the pair stays 1:1.
 */
export async function deleteMove(userId: string, reserveId: string, moveId: string) {
  await getReserve(userId, reserveId);
  // The pairing never changes after creation, so it is safe to read before locking.
  const peek = await prisma.reserveMove.findFirst({
    where: { id: moveId, reserveId }, include: { pairedMove: { select: { reserveId: true } }, pairedBy: { select: { id: true } } },
  });
  if (!peek) throw new NotFoundError('Move');
  if (peek.pairedBy) throw new AppError('Esta retirada pagou uma compra de euro: apague a compra na aba Euro', 409, 'FX_PAIRED');
  await prisma.$transaction(async (tx) => {
    await lockReserves(tx, [reserveId, peek.pairedMove?.reserveId]);
    const m = await tx.reserveMove.findFirst({ where: { id: moveId, reserveId } });
    if (!m) throw new NotFoundError('Move');
    if (m.kind !== 'WITHDRAW' && goesNegativeFrom(await otherMoves(tx, reserveId, moveId), fromDbDate(m.date))) {
      throw negative(m.kind === 'FX_BUY' ? 'Apagar esta compra deixaria a reserva em euro negativa' : 'Apagar este depósito deixaria a reserva negativa');
    }
    await tx.reserveMove.deleteMany({ where: { id: { in: m.pairedMoveId ? [m.id, m.pairedMoveId] : [m.id] } } });
  });
}

/** The user's euro reserve ("Euros Espanha", toward the Spain goal), created on the first call. Idempotent under concurrency. */
export async function ensureEurReserve(userId: string) {
  const goal = await getGoalByKind(userId, 'SPAIN_RESERVE');
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM goals WHERE id = ${goal.id}::uuid FOR UPDATE`; // serializes parallel first calls
    const found = await tx.reserve.findFirst({ where: { userId, currency: 'EUR' }, orderBy: { createdAt: 'asc' } });
    if (found) return { created: false, reserve: toReserveDto(found, await sumMoves(tx, { reserveId: found.id })) };
    const r = await tx.reserve.create({ data: { userId, name: 'Euros Espanha', currency: 'EUR', countsTowardGoalId: goal.id } });
    return { created: true, reserve: toReserveDto(r, new Prisma.Decimal(0)) };
  });
}

/**
 * Euro buy into an EUR reserve; the effective rate is brl/eur. From the BRL reserve, the same DB transaction
 * withdraws `brlAmount` there (rule 3: never negative on any day). From outside, an optional account pays in BRL.
 */
export async function fxBuy(userId: string, eurId: string, input: z.infer<typeof fxBuySchema>) {
  const eurReserve = await getReserve(userId, eurId);
  if (eurReserve.currency !== 'EUR') throw new AppError('Compre euro numa reserva em euro', 409, 'RESERVE_NOT_EUR');
  const from = input.source === 'BRL_RESERVE' ? await getReserve(userId, input.fromReserveId!) : null;
  if (from && from.currency !== 'BRL') throw new AppError('A origem precisa ser uma reserva em reais', 409, 'RESERVE_NOT_BRL');
  if (input.accountId) await usableAccount(userId, input.accountId);
  const rate = new Prisma.Decimal(input.brlAmount).div(input.eurAmount).toDecimalPlaces(6);
  const goalId = eurReserve.countsTowardGoalId;
  // No quote today: value the euros at this buy's rate, so the milestone still sees the money.
  const quote = goalId ? (await eurRate()) ?? { rate, stale: true } : null;
  return prisma.$transaction(async (tx) => {
    await lockReserves(tx, [eurId, from?.id]);
    const goal = goalId ? await tx.goal.findUnique({ where: { id: goalId } }) : null;
    const before = goal ? (await goalReserveValue(tx, goal.id, undefined, quote)).total : null;
    let withdraw: ReserveMove | null = null;
    if (from) {
      const moves = [...(await otherMoves(tx, from.id)), { date: input.date, kind: 'WITHDRAW' as const, amount: input.brlAmount }];
      if (goesNegativeFrom(moves, input.date)) throw negative('A reserva em reais ficaria negativa a partir dessa data');
      withdraw = await tx.reserveMove.create({
        data: { reserveId: from.id, date: toDbDate(input.date), kind: 'WITHDRAW', amount: input.brlAmount, note: 'Compra de euro' },
      });
    }
    const m = await tx.reserveMove.create({
      data: {
        reserveId: eurId, date: toDbDate(input.date), kind: 'FX_BUY', amount: input.eurAmount, brlAmount: input.brlAmount, rate,
        note: input.note ?? null, pairedMoveId: withdraw?.id ?? null,
      },
    });
    const t = input.accountId
      ? await tx.transaction.create({
        data: {
          userId, accountId: input.accountId, kind: 'RESERVE', amount: input.brlAmount, date: m.date,
          description: 'Compra de euro', note: m.note, reserveMoveId: m.id,
        },
      })
      : null;
    const milestone = goal && before ? crossedMilestone(before, (await goalReserveValue(tx, goal.id, undefined, quote)).total, goal.target) : null;
    const firstBuy = (await tx.reserveMove.count({ where: { kind: 'FX_BUY', reserve: { userId } } })) === 1;
    return { ...toMoveDto(m, t?.accountId ?? null), fromReserveId: from?.id ?? null, transactionId: t?.id ?? null, milestone, firstBuy };
  });
}

/** GET /reserves/fx/summary: the euro position (weighted average cost) and every buy, newest first. */
/** With `day`: only moves up to that day, at the quote in force on it. */
export async function fxOverview(userId: string, day?: string) {
  const [reserve, moves, quote] = await Promise.all([
    prisma.reserve.findFirst({ where: { userId, currency: 'EUR' }, orderBy: { createdAt: 'asc' } }),
    prisma.reserveMove.findMany({
      where: { reserve: { userId, currency: 'EUR' }, ...(day && { date: { lte: toDbDate(day) } }) }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      include: { transaction: { select: { accountId: true } }, pairedMove: { select: { reserveId: true } } },
    }),
    eurRate(day),
  ]);
  const buys = moves.filter((m) => m.kind === 'FX_BUY').reverse().map((m) => ({
    id: m.id, reserveId: m.reserveId, date: fromDbDate(m.date), eurAmount: m.amount.toFixed(2), brlAmount: m.brlAmount?.toFixed(2) ?? null,
    rate: m.rate?.toFixed(6) ?? null, source: m.pairedMoveId ? 'BRL_RESERVE' as const : 'EXTERNAL' as const,
    fromReserveId: m.pairedMove?.reserveId ?? null, accountId: m.transaction?.accountId ?? null, note: m.note,
  }));
  return { reserveId: reserve?.id ?? null, ...fxSummary(moves, quote?.rate ?? null), stale: !quote || quote.stale, buys };
}

/** GET /reserves/summary: gamification over all the user's reserves. */
export async function reservesSummary(userId: string) {
  const rows = await prisma.reserveMove.findMany({
    where: { kind: { in: ['DEPOSIT', 'FX_BUY'] }, reserve: { userId } }, select: { date: true }, distinct: ['date'],
  });
  return { monthlyDepositStreak: monthlyDepositStreak(rows.map((r) => fromDbDate(r.date)), todayLocal()) };
}
