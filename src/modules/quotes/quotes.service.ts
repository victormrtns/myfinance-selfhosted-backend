import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { AppError } from '../../shared/errors/index.js';
import { addDays, fromDbDate, toDbDate, todayLocal } from '../../shared/dates.js';

export const PAIRS = ['EUR-BRL', 'BTC-BRL'] as const;
export type Pair = (typeof PAIRS)[number];
export type QuoteFetcher = {
  /** Latest bid per pair (one request for all pairs). */
  latest(pairs: readonly Pair[]): Promise<Partial<Record<Pair, number>>>;
  /** Daily closes, any order; `date` = YYYY-MM-DD. */
  daily(pair: Pair, days: number): Promise<{ date: string; bid: number }[]>;
};

const BASE = 'https://economia.awesomeapi.com.br/json';
const getJson = async (url: string) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`AwesomeAPI ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
};
// AwesomeAPI rate-limits shared Vercel IPs (429 QuotaExceeded), so each pair has a keyless backup.
const BACKUP: Record<Pair, () => Promise<number>> = {
  'BTC-BRL': async () => Number(((await getJson('https://api.binance.com/api/v3/ticker/price?symbol=BTCBRL')) as { price: string }).price),
  'EUR-BRL': async () => Number(((await getJson('https://api.frankfurter.dev/v1/latest?base=EUR&symbols=BRL')) as { rates: { BRL: number } }).rates.BRL),
};
const valid = (n: number) => Number.isFinite(n) && n > 0;
const awesomeApi: QuoteFetcher = {
  async latest(pairs) {
    const body = (await getJson(`${BASE}/last/${pairs.join(',')}`).catch((e) => {
      console.warn(`quotes: AwesomeAPI failed, using backups: ${e?.message ?? e}`);
      return {};
    })) as Record<string, { bid: string }>;
    const out = await Promise.all(pairs.map(async (p) => {
      let bid = Number(body[p.replace('-', '')]?.bid);
      if (!valid(bid)) bid = await BACKUP[p]().catch(() => NaN);
      return valid(bid) ? [[p, bid] as const] : [];
    }));
    return Object.fromEntries(out.flat());
  },
  async daily(pair, days) {
    try {
      const body = (await getJson(`${BASE}/daily/${pair}/${days}`)) as { bid: string; timestamp: string }[];
      return body.map((q) => ({ date: todayLocal(new Date(Number(q.timestamp) * 1000)), bid: Number(q.bid) })).filter((q) => valid(q.bid));
    } catch (e) {
      if (pair !== 'EUR-BRL') throw e; // BTC keeps the old behaviour: no history backup
      console.warn(`quotes: AwesomeAPI history failed, using Frankfurter: ${(e as Error)?.message ?? e}`);
      const to = todayLocal();
      const body = (await getJson(`https://api.frankfurter.dev/v1/${addDays(to, -days)}..${to}?base=EUR&symbols=BRL`)) as { rates: Record<string, { BRL: number }> };
      return Object.entries(body.rates).map(([date, r]) => ({ date, bid: Number(r.BRL) })).filter((q) => valid(q.bid)).reverse(); // newest first, like AwesomeAPI
    }
  },
};

let fetcher: QuoteFetcher = awesomeApi;
/** Tests swap the network out; pass nothing to restore AwesomeAPI. */
export const setQuoteFetcher = (f?: QuoteFetcher) => { fetcher = f ?? awesomeApi; };

const FRESH_MS = 15 * 60_000;
const unavailable = () => new AppError('Cotação indisponível', 503, 'QUOTE_UNAVAILABLE');
type Row = { pair: string; date: Date; bid: Prisma.Decimal; fetchedAt: Date };
const toDto = (q: Row, stale: boolean) => ({ pair: q.pair as Pair, bid: q.bid.toFixed(6), date: fromDbDate(q.date), fetchedAt: q.fetchedAt.toISOString(), stale });
export type QuoteDto = ReturnType<typeof toDto>;

const lastRow = (pair: Pair, upTo?: string) =>
  prisma.quote.findFirst({ where: { pair, ...(upTo && { date: { lte: toDbDate(upTo) } }) }, orderBy: { date: 'desc' } });

/** Today's quotes, cached 15 min; on network failure the last cached value comes back with stale: true. */
export async function getQuotes(pairs: readonly Pair[], now = new Date()): Promise<QuoteDto[]> {
  const today = todayLocal(now);
  const cached = await Promise.all(pairs.map((p) => lastRow(p)));
  const isFresh = (r: Row | null) => !!r && fromDbDate(r.date) === today && now.getTime() - r.fetchedAt.getTime() < FRESH_MS;
  const missing = pairs.filter((_, i) => !isFresh(cached[i]));
  let fetched: Partial<Record<Pair, number>> = {};
  if (missing.length) fetched = await fetcher.latest(missing).catch((e) => { console.warn(`quotes: latest failed: ${e?.cause?.code ?? e?.message ?? e}`); return {}; });
  return Promise.all(pairs.map(async (p, i) => {
    const bid = fetched[p];
    if (bid !== undefined) {
      const data = { bid: new Prisma.Decimal(bid).toDecimalPlaces(6), fetchedAt: now };
      return toDto(await prisma.quote.upsert({ where: { pair_date: { pair: p, date: toDbDate(today) } }, create: { pair: p, date: toDbDate(today), ...data }, update: data }), false);
    }
    const r = cached[i];
    if (!r) throw unavailable();
    return toDto(r, !isFresh(r));
  }));
}

export const getQuote = async (pair: Pair, now = new Date()) => (await getQuotes([pair], now))[0];

/** The quote in force on `day` (weekends fall back to the previous close): DB first, else backfill from the daily history. */
export async function getQuoteOn(pair: Pair, day: string, now = new Date()): Promise<QuoteDto> {
  const today = todayLocal(now);
  if (day >= today) return getQuote(pair, now);
  const hit = await prisma.quote.findUnique({ where: { pair_date: { pair, date: toDbDate(day) } } });
  if (hit) return toDto(hit, false);
  const span = Math.round((toDbDate(today).getTime() - toDbDate(day).getTime()) / 86_400_000) + 5;
  const history = await fetcher.daily(pair, Math.min(span, 360)).catch(() => []);
  const seen = new Set<string>();
  for (const q of history) {
    // Today's row belongs to the live cache; the first point of each day wins (the API lists newest first).
    if (q.date >= today || seen.has(q.date)) continue;
    seen.add(q.date);
    await prisma.quote.upsert({
      where: { pair_date: { pair, date: toDbDate(q.date) } }, update: {},
      create: { pair, date: toDbDate(q.date), bid: new Prisma.Decimal(q.bid).toDecimalPlaces(6), fetchedAt: now },
    });
  }
  const r = await lastRow(pair, day);
  if (!r) throw unavailable();
  return toDto(r, seen.size === 0); // stale: history fetch failed, best cached value
}
