import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import { todayLocal } from '../../shared/dates.js';
import { setQuoteFetcher } from '../quotes/quotes.service.js';
import { portfolioSummary } from './portfolio.js';

const btc = { totalSats: 1_500_000, paidBrl: '5000.00', pricedValueBrl: '6000.00', valueBrl: '9000.00', stale: false };
const fx = { eurBalance: '1000.00', brlPaid: '6000.00', valueBrl: '6200.00', stale: false };
const none = { btc: { totalSats: 0, paidBrl: null, pricedValueBrl: null, valueBrl: null, stale: true }, fx: { eurBalance: '0.00', brlPaid: '0.00', valueBrl: null, stale: true } };

describe('portfolioSummary', () => {
  it('BTC + euro: paid, value today and gain; BTC without price sits at the quote on both sides', () => {
    expect(portfolioSummary(btc, fx)).toEqual({
      paidBrl: '14000.00', valueBrl: '15200.00', gainBrl: '1200.00', gainPct: 0.0857, neutralBrl: '3000.00', stale: false,
      btc: { paidBrl: '8000.00', valueBrl: '9000.00', gainBrl: '1000.00', gainPct: 0.125, sats: 1_500_000 },
      eur: { paidBrl: '6000.00', valueBrl: '6200.00', gainBrl: '200.00', gainPct: 0.0333, eur: '1000.00' },
    });
  });
  it('only unpriced BTC: all neutral, zero gain', () => {
    const p = portfolioSummary({ totalSats: 500_000, paidBrl: null, pricedValueBrl: null, valueBrl: '3000.00', stale: false }, none.fx);
    expect(p).toMatchObject({ paidBrl: '3000.00', valueBrl: '3000.00', gainBrl: '0.00', gainPct: 0, neutralBrl: '3000.00', stale: false });
  });
  it('in the red, and one side alone', () => {
    expect(portfolioSummary(none.btc, { ...fx, valueBrl: '5400.00' })).toMatchObject({ paidBrl: '6000.00', valueBrl: '5400.00', gainBrl: '-600.00', gainPct: -0.1, neutralBrl: null });
  });
  it('nothing held: zeros, no percentage, not stale; no quote for something held: no value', () => {
    expect(portfolioSummary(none.btc, none.fx)).toMatchObject({ paidBrl: '0.00', valueBrl: '0.00', gainBrl: '0.00', gainPct: null, stale: false });
    expect(portfolioSummary({ ...btc, pricedValueBrl: null, valueBrl: null, stale: true }, fx)).toMatchObject({ valueBrl: null, gainBrl: null, gainPct: null, stale: true });
    expect(portfolioSummary(btc, { ...fx, valueBrl: null, stale: true })).toMatchObject({ valueBrl: null, gainPct: null, stale: true, btc: { gainBrl: '1000.00' } });
  });
});

describe('GET /portfolio/summary', () => {
  const app = buildTestApp();
  const h = authHeader();
  beforeEach(async () => { await resetDb(); setQuoteFetcher({ latest: async (pairs) => Object.fromEntries(pairs.map((p) => [p, p === 'EUR-BRL' ? 6.2 : 600000])), daily: async () => [] }); });
  afterAll(async () => { setQuoteFetcher(); await (await app).close(); });

  it('needs auth, and puts the two summaries together', async () => {
    const a = await app, T = todayLocal();
    expect((await a.inject({ method: 'GET', url: '/portfolio/summary' })).statusCode).toBe(401);
    const post = (url: string, payload?: object) => a.inject({ method: 'POST', url, headers: h, payload });
    await a.inject({ method: 'GET', url: '/goals', headers: h });
    await post('/btc/entries', { date: T, sats: 1_000_000, brlPaid: '5000' });
    await post('/btc/entries', { date: T, sats: 500_000 });
    const eur = (await post('/reserves/eur')).json();
    await post(`/reserves/${eur.id}/fx-buy`, { date: T, eurAmount: '1000', brlAmount: '6000', source: 'EXTERNAL' });
    const res = await a.inject({ method: 'GET', url: '/portfolio/summary', headers: h });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ paidBrl: '14000.00', valueBrl: '15200.00', gainBrl: '1200.00', gainPct: 0.0857, neutralBrl: '3000.00', stale: false });
  });
});
