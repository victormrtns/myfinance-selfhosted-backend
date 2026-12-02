import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import { prisma } from '../../shared/db/prisma.js';
import { getQuote, getQuoteOn, setQuoteFetcher, type QuoteFetcher } from './quotes.service.js';

const app = await buildTestApp();
afterAll(() => { setQuoteFetcher(); return app.close(); });

const NOW = new Date('2026-12-10T15:00:00Z'); // 12:00 in São Paulo
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);
let fetcher: { latest: ReturnType<typeof vi.fn>; daily: ReturnType<typeof vi.fn> };
beforeEach(async () => {
  await resetDb();
  fetcher = {
    latest: vi.fn(async (pairs: string[]) => Object.fromEntries(pairs.map((p) => [p, p === 'EUR-BRL' ? 6.1 : 600000]))),
    daily: vi.fn(async () => [
      { date: '2026-12-10', bid: 6.2 }, { date: '2026-12-09', bid: 6.05 }, { date: '2026-12-09', bid: 6.0 }, { date: '2026-12-05', bid: 5.9 },
    ]),
  };
  setQuoteFetcher(fetcher as unknown as QuoteFetcher);
});

describe('quotes', () => {
  it('fetches, stores today and serves the cache for 15 minutes', async () => {
    expect(await getQuote('EUR-BRL', NOW)).toEqual({ pair: 'EUR-BRL', bid: '6.100000', date: '2026-12-10', fetchedAt: NOW.toISOString(), stale: false });
    await getQuote('EUR-BRL', later(14));
    expect(fetcher.latest).toHaveBeenCalledTimes(1);
    fetcher.latest.mockResolvedValueOnce({ 'EUR-BRL': 6.3 });
    expect((await getQuote('EUR-BRL', later(16))).bid).toBe('6.300000');
    expect(fetcher.latest).toHaveBeenCalledTimes(2);
    expect(await prisma.quote.count()).toBe(1); // today's row refreshed in place
  });

  it('on network failure returns the last cached value as stale', async () => {
    await getQuote('BTC-BRL', NOW);
    fetcher.latest.mockRejectedValue(new Error('timeout'));
    expect(await getQuote('BTC-BRL', later(60))).toMatchObject({ bid: '600000.000000', stale: true, fetchedAt: NOW.toISOString() });
  });

  it('GET /quotes answers 503 QUOTE_UNAVAILABLE only when nothing is cached', async () => {
    fetcher.latest.mockRejectedValue(new Error('down'));
    const r = await app.inject({ method: 'GET', url: '/quotes?pairs=EUR-BRL', headers: authHeader() });
    expect(r.statusCode).toBe(503);
    expect(r.json().error.code).toBe('QUOTE_UNAVAILABLE');
    fetcher.latest.mockReset().mockResolvedValue({ 'EUR-BRL': 6.1, 'BTC-BRL': 600000 });
    const ok = await app.inject({ method: 'GET', url: '/quotes', headers: authHeader() });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().map((q: { pair: string; stale: boolean }) => [q.pair, q.stale])).toEqual([['EUR-BRL', false], ['BTC-BRL', false]]);
    expect(fetcher.latest).toHaveBeenLastCalledWith(['EUR-BRL', 'BTC-BRL']); // one request for both
    expect((await app.inject({ method: 'GET', url: '/quotes?pairs=XYZ', headers: authHeader() })).statusCode).toBe(400);
  });

  it('getQuoteOn backfills history once and falls back to the previous close', async () => {
    expect(await getQuoteOn('EUR-BRL', '2026-12-09', NOW)).toMatchObject({ bid: '6.050000', date: '2026-12-09', stale: false });
    expect(await prisma.quote.count()).toBe(2); // today's point skipped: it belongs to the live cache
    expect((await getQuoteOn('EUR-BRL', '2026-12-09', NOW)).bid).toBe('6.050000');
    expect(fetcher.daily).toHaveBeenCalledTimes(1);
    expect(await getQuoteOn('EUR-BRL', '2026-12-07', NOW)).toMatchObject({ date: '2026-12-05', bid: '5.900000' }); // weekend
    fetcher.daily.mockRejectedValue(new Error('down'));
    await expect(getQuoteOn('EUR-BRL', '2026-11-01', NOW)).rejects.toMatchObject({ code: 'QUOTE_UNAVAILABLE' });
  });
});

describe('AwesomeAPI 429 (shared Vercel IPs)', () => {
  it('falls back to Binance (BTC) and Frankfurter (EUR)', async () => {
    setQuoteFetcher(); // real fetcher, network stubbed
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (u) => {
      const url = String(u);
      if (url.includes('awesomeapi')) return json({ status: 429, code: 'QuotaExceeded' }, 429);
      if (url.includes('binance')) return json({ symbol: 'BTCBRL', price: '339388.00000000' });
      return json({ base: 'EUR', rates: { BRL: 6.0563 } });
    });
    try {
      expect((await getQuote('BTC-BRL', NOW)).bid).toBe('339388.000000');
      expect((await getQuote('EUR-BRL', NOW)).bid).toBe('6.056300');
    } finally { spy.mockRestore(); }
  });

  it('EUR history falls back to Frankfurter; BTC history does not', async () => {
    setQuoteFetcher();
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    const urls: string[] = [];
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (u) => {
      const url = String(u);
      urls.push(url);
      if (url.includes('awesomeapi')) return json({ status: 429, code: 'QuotaExceeded' }, 429);
      if (url.includes('frankfurter')) return json({ base: 'EUR', rates: { '2026-12-04': { BRL: 6.01 }, '2026-12-07': { BRL: 6.07 } } });
      return json({}, 500);
    });
    try {
      expect(await getQuoteOn('EUR-BRL', '2026-12-06', NOW)).toMatchObject({ bid: '6.010000', date: '2026-12-04', stale: false }); // Sunday → Friday
      expect(urls.find((x) => x.includes('frankfurter'))).toMatch(/\/v1\/\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}\?base=EUR&symbols=BRL$/);
      await expect(getQuoteOn('BTC-BRL', '2026-12-06', NOW)).rejects.toMatchObject({ code: 'QUOTE_UNAVAILABLE' });
      expect(urls.filter((x) => x.includes('frankfurter'))).toHaveLength(1);
    } finally { spy.mockRestore(); }
  });
});
