import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import { todayLocal, addDays } from '../../shared/dates.js';
import { setQuoteFetcher } from '../quotes/quotes.service.js';
import { crossedMillion } from './btc.service.js';

const app = await buildTestApp();
afterAll(() => { setQuoteFetcher(); return app.close(); });
let down = false;
beforeEach(async () => {
  await resetDb();
  down = false;
  setQuoteFetcher({
    latest: async () => { if (down) throw new Error('down'); return { 'BTC-BRL': 500000 }; },
    daily: async () => [],
  });
});

const h = authHeader();
const add = (payload: object) => app.inject({ method: 'POST', url: '/btc/entries', headers: h, payload });
const summary = async () => (await app.inject({ method: 'GET', url: '/btc/summary', headers: h })).json();

describe('btc', () => {
  it('adds entries and summarizes sats, BTC and R$ value', async () => {
    const r = await add({ date: '2026-12-01', sats: 1_200_000, note: 'DCA' });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ date: '2026-12-01', sats: 1_200_000, note: 'DCA', totalSats: 1_200_000, milestone: 1_000_000 });
    expect((await add({ date: '2026-12-02', sats: -200_000 })).json()).toMatchObject({ totalSats: 1_000_000, milestone: null });
    expect(await summary()).toMatchObject({
      totalSats: 1_000_000, btc: '0.01000000', priceBrl: '500000.00', valueBrl: '5000.00', stale: false, goalSats: 5_000_000, progressPct: 20, entries: 2,
    });
    const list = (await app.inject({ method: 'GET', url: '/btc/entries', headers: h })).json();
    expect(list.map((e: { sats: number }) => e.sats)).toEqual([-200_000, 1_200_000]);
  });

  it('rejects an entry or delete that would make the total negative, even in parallel', async () => {
    const buy = (await add({ date: '2026-12-01', sats: 1000 })).json();
    const r = await add({ date: '2026-12-02', sats: -1001 });
    expect(r.statusCode).toBe(422);
    expect(r.json().error.code).toBe('BTC_NEGATIVE');
    const results = await Promise.all([add({ date: '2026-12-02', sats: -600 }), add({ date: '2026-12-02', sats: -600 })]);
    expect(results.map((x) => x.statusCode).sort()).toEqual([201, 422]);
    const del = await app.inject({ method: 'DELETE', url: `/btc/entries/${buy.id}`, headers: h });
    expect(del.json().error.code).toBe('BTC_NEGATIVE');
    expect((await summary()).totalSats).toBe(400);
    expect((await add({ date: '2026-12-02', sats: 0 })).statusCode).toBe(400);
  });

  it('404 on unknown entry', async () => {
    const e = (await add({ date: '2026-12-01', sats: 10 })).json();
    expect((await app.inject({ method: 'DELETE', url: `/btc/entries/${crypto.randomUUID()}`, headers: h })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/btc/entries/${e.id}`, headers: h })).statusCode).toBe(204);
    expect((await summary()).entries).toBe(0);
  });

  it('summary still works without any quote', async () => {
    down = true;
    await add({ date: '2026-12-01', sats: 10 });
    expect(await summary()).toMatchObject({ totalSats: 10, priceBrl: null, valueBrl: null, stale: true });
  });

  it('feeds the fixed BTC goal with total sats up to today; other goals untouched', async () => {
    await add({ date: todayLocal(), sats: 2_500_000 });
    await add({ date: addDays(todayLocal(), 3), sats: 100 }); // future-dated: not counted yet
    const goals = (await app.inject({ method: 'GET', url: '/goals', headers: h })).json().goals;
    const btc = goals.find((g: { kind: string }) => g.kind === 'BTC_SATS');
    expect(btc).toMatchObject({ target: 5_000_000, unit: 'sats', current: 2_500_000, progressPct: 50 });
    expect(goals.find((g: { kind: string }) => g.kind === 'TRAINING_JIU').current).toBe(0);
    expect(goals.find((g: { kind: string }) => g.kind === 'SPAIN_RESERVE').current).toBe(0);
  });

  it('crossedMillion', () => {
    expect(crossedMillion(900_000, 2_100_000)).toBe(2_000_000);
    expect(crossedMillion(1_000_000, 1_999_999)).toBeNull();
    expect(crossedMillion(2_000_000, 500_000)).toBeNull();
  });
});
