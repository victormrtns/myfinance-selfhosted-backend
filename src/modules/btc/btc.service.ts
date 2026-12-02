import { Prisma, type BtcEntry } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { AppError, NotFoundError } from '../../shared/errors/index.js';
import { fromDbDate, toDbDate } from '../../shared/dates.js';
import { getQuote, getQuoteOn, type QuoteDto } from '../quotes/quotes.service.js';
import type { z } from 'zod';
import type { entrySchema } from './btc.schema.js';

export const GOAL_SATS = 5_000_000;
const SATS_PER_BTC = 100_000_000;

// sats stay far below 2^53 (21M BTC = 2.1e15), so a JSON number is exact.
const toDto = (e: BtcEntry) => ({ id: e.id, date: fromDbDate(e.date), sats: Number(e.sats), note: e.note, brlPaid: e.brlPaid?.toFixed(2) ?? null });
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
    const e = await tx.btcEntry.create({ data: { userId, date: toDbDate(input.date), sats: BigInt(input.sats), note: input.note ?? null, brlPaid: input.brlPaid ?? null } });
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

/**
 * Cost basis by running average price, entries in chronological order.
 * Only purchases with brlPaid are "priced"; unpriced purchases are valued at the current quote and stay out
 * of the average and of gain/loss. A sale removes sats from the priced pool at the pool's average price
 * (cost basis shrinks proportionally, avg price unchanged), capped at the pool size.
 */
export function costBasis(entries: { sats: number; brlPaid: string | null }[]) {
  let sats = new Prisma.Decimal(0);
  let paid = new Prisma.Decimal(0);
  for (const e of entries) {
    if (e.sats > 0 && e.brlPaid) { sats = sats.plus(e.sats); paid = paid.plus(e.brlPaid); }
    else if (e.sats < 0 && sats.gt(0)) {
      const sold = Prisma.Decimal.min(sats, -e.sats);
      paid = paid.times(sats.minus(sold)).div(sats);
      sats = sats.minus(sold);
    }
  }
  return { pricedSats: sats, paid };
}

/** With `day`: only entries up to that day, at the quote in force on it. */
export async function summary(userId: string, day?: string) {
  const where = { userId, ...(day && { date: { lte: toDbDate(day) } }) };
  const [sats, entries] = await Promise.all([totalSats(prisma, userId, day), prisma.btcEntry.count({ where })]);
  // No quote at all (never fetched, API down) still shows the sats.
  const quote: QuoteDto | null = await (day ? getQuoteOn('BTC-BRL', day) : getQuote('BTC-BRL')).catch((e) => { if (e instanceof AppError && e.code === 'QUOTE_UNAVAILABLE') return null; throw e; });
  const rows = await prisma.btcEntry.findMany({ where, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] });
  const { pricedSats, paid } = costBasis(rows.map(toDto));
  const priced = pricedSats.gt(0);
  const pricedValue = quote && priced ? pricedSats.div(SATS_PER_BTC).times(quote.bid) : null;
  const gain = pricedValue ? pricedValue.minus(paid) : null;
  const btc = new Prisma.Decimal(sats).div(SATS_PER_BTC);
  return {
    totalSats: sats,
    btc: btc.toFixed(8),
    priceBrl: quote ? new Prisma.Decimal(quote.bid).toFixed(2) : null,
    valueBrl: quote ? btc.times(quote.bid).toFixed(2) : null,
    avgPriceBrl: priced ? paid.div(pricedSats).times(SATS_PER_BTC).toFixed(2) : null,
    paidBrl: priced ? paid.toFixed(2) : null,
    pricedValueBrl: pricedValue?.toFixed(2) ?? null,
    gainBrl: gain?.toFixed(2) ?? null,
    gainPct: gain && paid.gt(0) ? gain.div(paid).times(100).toFixed(2) : null,
    quoteAt: quote?.fetchedAt ?? null,
    stale: quote ? quote.stale : true,
    goalSats: GOAL_SATS,
    progressPct: Math.min(100, Math.round((sats / GOAL_SATS) * 1000) / 10),
    entries,
  };
}
