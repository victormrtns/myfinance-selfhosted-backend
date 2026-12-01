import { Prisma, type BtcEntry } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { AppError, NotFoundError } from '../../shared/errors/index.js';
import { fromDbDate, toDbDate } from '../../shared/dates.js';
import { getQuote, type QuoteDto } from '../quotes/quotes.service.js';
import type { z } from 'zod';
import type { entrySchema } from './btc.schema.js';

export const GOAL_SATS = 5_000_000;
const SATS_PER_BTC = 100_000_000;

// sats stay far below 2^53 (21M BTC = 2.1e15), so a JSON number is exact.
const toDto = (e: BtcEntry) => ({ id: e.id, date: fromDbDate(e.date), sats: Number(e.sats), note: e.note });
const negative = () => new AppError('O saldo de sats ficaria negativo', 422, 'BTC_NEGATIVE');

/** Total sats; with `upTo`, only entries dated on or before that day. */
export async function totalSats(db: Prisma.TransactionClient, userId: string, upTo?: string): Promise<number> {
  const r = await db.btcEntry.aggregate({ where: { userId, ...(upTo && { date: { lte: toDbDate(upTo) } }) }, _sum: { sats: true } });
  return Number(r._sum.sats ?? 0n);
}

/** Highest whole million crossed going from `before` to `after`, or null. */
export const crossedMillion = (before: number, after: number) =>
  Math.floor(after / 1_000_000) > Math.floor(before / 1_000_000) && after >= 1_000_000 ? Math.floor(after / 1_000_000) * 1_000_000 : null;

/** Serializes writes per user (row lock on users, READ COMMITTED): the total check and the write can't interleave. */
const lockUser = (tx: Prisma.TransactionClient, userId: string) => tx.$executeRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR UPDATE`;

export async function listEntries(userId: string) {
  const rows = await prisma.btcEntry.findMany({ where: { userId }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] });
  return rows.map(toDto);
}

export async function addEntry(userId: string, input: z.infer<typeof entrySchema>) {
  return prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const before = await totalSats(tx, userId);
    const after = before + input.sats;
    if (after < 0) throw negative();
    const e = await tx.btcEntry.create({ data: { userId, date: toDbDate(input.date), sats: BigInt(input.sats), note: input.note ?? null } });
    return { ...toDto(e), totalSats: after, milestone: crossedMillion(before, after) };
  });
}

export async function deleteEntry(userId: string, id: string) {
  await prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const e = await tx.btcEntry.findFirst({ where: { id, userId } });
    if (!e) throw new NotFoundError('Entry');
    if ((await totalSats(tx, userId)) - Number(e.sats) < 0) throw negative();
    await tx.btcEntry.delete({ where: { id } });
  });
}

export async function summary(userId: string) {
  const [sats, entries] = await Promise.all([totalSats(prisma, userId), prisma.btcEntry.count({ where: { userId } })]);
  // No quote at all (never fetched, API down) still shows the sats.
  const quote: QuoteDto | null = await getQuote('BTC-BRL').catch((e) => { if (e instanceof AppError && e.code === 'QUOTE_UNAVAILABLE') return null; throw e; });
  const btc = new Prisma.Decimal(sats).div(SATS_PER_BTC);
  return {
    totalSats: sats,
    btc: btc.toFixed(8),
    priceBrl: quote ? new Prisma.Decimal(quote.bid).toFixed(2) : null,
    valueBrl: quote ? btc.times(quote.bid).toFixed(2) : null,
    quoteAt: quote?.fetchedAt ?? null,
    stale: quote ? quote.stale : true,
    goalSats: GOAL_SATS,
    progressPct: Math.min(100, Math.round((sats / GOAL_SATS) * 1000) / 10),
    entries,
  };
}
