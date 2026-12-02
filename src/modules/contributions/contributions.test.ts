import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import { monthKey, todayLocal } from '../../shared/dates.js';
import { setQuoteFetcher } from '../quotes/quotes.service.js';
import { prevMonth } from './contributions.js';

const app = await buildTestApp();
let daily: { date: string; bid: number }[] = [];
afterAll(() => { setQuoteFetcher(); return app.close(); });
beforeEach(async () => {
  await resetDb();
  daily = [];
  setQuoteFetcher({ latest: async (pairs) => Object.fromEntries(pairs.map((p) => [p, p === 'EUR-BRL' ? 6.2 : 600000])), daily: async () => daily });
});

const h = authHeader();
const req = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => app.inject({ method, url, headers: h, payload });
const get = async (url: string) => (await req('GET', url)).json();
const T = todayLocal();
const M = monthKey(T), P = prevMonth(M);

describe('/contributions/settings', () => {
  it('starts null with the Spain pace as suggestion; PUT sets and clears it; validates', async () => {
    const s = await get('/contributions/settings');
    expect(s.min).toBeNull();
    expect(Number(s.suggested)).toBeGreaterThan(0);
    expect((await req('PUT', '/contributions/settings', { min: '2500' })).json()).toEqual({ min: '2500.00', suggested: s.suggested });
    expect((await req('PUT', '/contributions/settings', { min: '-1' })).statusCode).toBe(400);
    expect((await req('PUT', '/contributions/settings', { min: null })).json().min).toBeNull();
  });

  it('20 parallel PUTs: one of the values wins, never 500', async () => {
    await get('/contributions/settings'); // user + goals seeded first, like the stress suite
    const res = await Promise.all(Array.from({ length: 20 }, (_, i) => req('PUT', '/contributions/settings', { min: String(1000 + i) })));
    expect(res.map((r) => r.statusCode).filter((c) => c !== 200)).toEqual([]);
    const min = Number((await get('/contributions/settings')).min);
    expect(min).toBeGreaterThanOrEqual(1000);
    expect(min).toBeLessThan(1020);
  });
});

describe('GET /contributions/summary', () => {
  it('reserve net + euro buys (paired ones once) + BTC (brlPaid or the day price), vs the minimum', async () => {
    daily = [{ date: `${P}-15`, bid: 500000 }];
    const brl = (await get('/reserves'))[0];
    const eur = (await req('POST', '/reserves/eur')).json();
    await req('PUT', '/contributions/settings', { min: '1000' });
    // Previous month: 1000 deposited, 200 of it turned into euros (pair: no double count), BTC at the day price.
    await req('POST', `/reserves/${brl.id}/moves`, { date: `${P}-02`, kind: 'DEPOSIT', amount: '1000' });
    await req('POST', `/reserves/${eur.id}/fx-buy`, { date: `${P}-03`, eurAmount: '32', brlAmount: '200', source: 'BRL_RESERVE', fromReserveId: brl.id });
    await req('POST', '/btc/entries', { date: `${P}-15`, sats: 100_000 }); // 500 at that day's 500k
    // This month: external euro buy 310, BTC with brlPaid 650, a withdrawal of 100, a BTC sell at today's 600k.
    await req('POST', `/reserves/${eur.id}/fx-buy`, { date: T, eurAmount: '50', brlAmount: '310', source: 'EXTERNAL' });
    await req('POST', '/btc/entries', { date: T, sats: 100_000, brlPaid: '650' });
    await req('POST', `/reserves/${brl.id}/moves`, { date: T, kind: 'WITHDRAW', amount: '100' });
    await req('POST', '/btc/entries', { date: T, sats: -10_000 }); // −60

    const r = await get(`/contributions/summary?month=${M}`);
    expect(r).toMatchObject({ min: '1000.00', minIsSuggested: false, stale: false, streakAtMin: 1, bestStreakAtMin: 1, recordMonth: { month: P, total: '1500.00' } });
    expect(r.months).toHaveLength(12);
    expect(r.months.slice(-2)).toEqual([
      { month: P, total: '1500.00', reserveBrl: '1000.00', eurBrl: '0.00', btcBrl: '500.00' },
      { month: M, total: '800.00', reserveBrl: '-100.00', eurBrl: '310.00', btcBrl: '590.00' },
    ]);
    expect(r.current).toEqual({ month: M, total: '800.00', vsMin: '-200.00', vsPrevMonth: '-700.00', vsAvg3: '-700.00', incomePct: null, status: 'BELOW' });
    expect(r.avg12).toBe('1150.00');
    // 800 < 1000: the current month is not there yet, so the streak is last month's.
  });

  it('defaults to the current month, uses the suggested min and the month income', async () => {
    const acc = (await req('POST', '/accounts', { name: 'Conta' })).json();
    await req('POST', '/transactions', { accountId: acc.id, kind: 'INCOME', amount: '5000', date: T, description: 'Salário' });
    const brl = (await get('/reserves'))[0];
    await req('POST', `/reserves/${brl.id}/moves`, { date: T, kind: 'DEPOSIT', amount: '500' });
    const r = await get('/contributions/summary');
    const s = await get('/contributions/settings');
    expect(r).toMatchObject({ min: s.suggested, minIsSuggested: true });
    expect(r.current).toMatchObject({ month: M, total: '500.00', incomePct: 10 });
  });

  it('BTC with no quote at all: left out and flagged stale; bad month is 400', async () => {
    setQuoteFetcher({ latest: async () => { throw new Error('down'); }, daily: async () => [] });
    await req('POST', '/btc/entries', { date: `${P}-10`, sats: 1000 });
    const r = await get(`/contributions/summary?month=${M}`);
    expect(r.stale).toBe(true);
    expect(r.current.total).toBe('0.00');
    expect((await req('GET', '/contributions/summary?month=2027-13')).statusCode).toBe(400);
  });
});
