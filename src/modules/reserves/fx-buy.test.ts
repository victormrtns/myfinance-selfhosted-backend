import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import { todayLocal } from '../../shared/dates.js';
import { setQuoteFetcher, type QuoteFetcher } from '../quotes/quotes.service.js';

const app = await buildTestApp();
let eurBid: number | null = 6.2;
const fetcher: QuoteFetcher = {
  latest: async (pairs) => (eurBid === null ? Promise.reject(new Error('down')) : Object.fromEntries(pairs.map((p) => [p, p === 'EUR-BRL' ? eurBid : 600000]))),
  daily: async () => [],
};
afterAll(() => { setQuoteFetcher(); return app.close(); });
beforeEach(async () => { await resetDb(); eurBid = 6.2; setQuoteFetcher(fetcher); });

const h = authHeader();
const get = async (url: string) => (await app.inject({ method: 'GET', url, headers: h })).json();
const post = (url: string, payload?: object) => app.inject({ method: 'POST', url, headers: h, payload });
const del = (url: string) => app.inject({ method: 'DELETE', url, headers: h });
const reserves = () => get('/reserves');
const brl = async () => (await reserves()).find((r: { currency: string }) => r.currency === 'BRL');
const eur = async () => (await post('/reserves/eur')).json();
const spainGoal = async () => (await get('/goals')).goals.find((g: { kind: string }) => g.kind === 'SPAIN_RESERVE');
const T = todayLocal();

describe('EUR reserve', () => {
  it('POST /reserves/eur creates "Euros Espanha" once (201, then 200), toward the Spain goal, even in parallel', async () => {
    const goal = await spainGoal();
    const first = await post('/reserves/eur');
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ name: 'Euros Espanha', currency: 'EUR', balance: '0.00', goalId: goal.id });
    const again = await Promise.all(Array.from({ length: 5 }, () => post('/reserves/eur')));
    expect(again.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect(again.every((r) => r.json().id === first.json().id)).toBe(true);
    expect((await reserves()).map((r: { currency: string }) => r.currency)).toEqual(['BRL', 'EUR']);
  });

  it('creating the EUR reserve changes no BRL move, reserve, goal or account balance', async () => {
    const { id } = await brl();
    const acc = (await post('/accounts', { name: 'Nubank', initialBalance: '5000' })).json();
    await post(`/reserves/${id}/moves`, { date: '2026-12-01', kind: 'DEPOSIT', amount: '1500', accountId: acc.id });
    await post(`/reserves/${id}/moves`, { date: '2026-12-02', kind: 'WITHDRAW', amount: '200.50' });
    await post('/transactions', { accountId: acc.id, kind: 'EXPENSE', amount: '99.90', date: '2026-12-03', description: 'Mercado' });
    const snap = async () => ({
      reserve: await brl(), moves: await get(`/reserves/${id}/moves`), accounts: await get('/accounts'),
      tx: await get('/transactions?month=2026-12'), goal: (await spainGoal()).current,
    });
    const before = await snap();
    expect(before.accounts[0].balance).toBe('3400.10');
    expect(before.moves.every((m: { brlAmount: null; rate: null; pairedMoveId: null }) => m.brlAmount === null && m.rate === null && m.pairedMoveId === null)).toBe(true);
    const e = await eur();
    await post(`/reserves/${e.id}/moves`, { date: '2026-12-04', kind: 'DEPOSIT', amount: '0.01' });
    await del(`/reserves/${e.id}/moves/${(await get(`/reserves/${e.id}/moves`))[0].id}`);
    expect(await snap()).toEqual(before);
  });
});

describe('POST /reserves/:eurId/fx-buy', () => {
  it('from the BRL reserve: a paired WITHDRAW there and an FX_BUY here, rate = brl/eur', async () => {
    const b = await brl();
    const e = await eur();
    await post(`/reserves/${b.id}/moves`, { date: '2026-12-01', kind: 'DEPOSIT', amount: '10000' });
    const r = await post(`/reserves/${e.id}/fx-buy`, { date: '2026-12-02', eurAmount: '1000', brlAmount: '6150', source: 'BRL_RESERVE', fromReserveId: b.id });
    expect(r.statusCode).toBe(201);
    const buy = r.json();
    expect(buy).toMatchObject({ kind: 'FX_BUY', amount: '1000.00', brlAmount: '6150.00', rate: '6.150000', fromReserveId: b.id, accountId: null, firstBuy: true });
    expect((await reserves()).map((x: { balance: string }) => x.balance)).toEqual(['3850.00', '1000.00']);
    const w = (await get(`/reserves/${b.id}/moves`))[0];
    expect(w).toMatchObject({ kind: 'WITHDRAW', amount: '6150.00', note: 'Compra de euro', pairedMoveId: buy.id });
    expect(buy.pairedMoveId).toBe(w.id);
    const second = await post(`/reserves/${e.id}/fx-buy`, { date: '2026-12-03', eurAmount: '10', brlAmount: '61', source: 'BRL_RESERVE', fromReserveId: b.id });
    expect(second.json().firstBuy).toBe(false);
  });

  it('rule 3: refused if the BRL reserve would go negative on any day from the buy on; nothing is written', async () => {
    const b = await brl();
    const e = await eur();
    await post(`/reserves/${b.id}/moves`, { date: '2026-12-01', kind: 'DEPOSIT', amount: '1000' });
    await post(`/reserves/${b.id}/moves`, { date: '2026-12-10', kind: 'WITHDRAW', amount: '800' });
    const r = await post(`/reserves/${e.id}/fx-buy`, { date: '2026-12-05', eurAmount: '50', brlAmount: '300', source: 'BRL_RESERVE', fromReserveId: b.id });
    expect(r.statusCode).toBe(422);
    expect(r.json().error.code).toBe('RESERVE_NEGATIVE');
    expect((await reserves()).map((x: { balance: string }) => x.balance)).toEqual(['200.00', '0.00']);
    expect(await get(`/reserves/${e.id}/moves`)).toEqual([]);
  });

  it('deleting the buy deletes its WITHDRAW; the WITHDRAW alone cannot be deleted', async () => {
    const b = await brl();
    const e = await eur();
    await post(`/reserves/${b.id}/moves`, { date: '2026-12-01', kind: 'DEPOSIT', amount: '1000' });
    const buy = (await post(`/reserves/${e.id}/fx-buy`, { date: '2026-12-02', eurAmount: '100', brlAmount: '620', source: 'BRL_RESERVE', fromReserveId: b.id })).json();
    const w = await del(`/reserves/${b.id}/moves/${buy.pairedMoveId}`);
    expect(w.statusCode).toBe(409);
    expect(w.json().error.code).toBe('FX_PAIRED');
    expect((await del(`/reserves/${e.id}/moves/${buy.id}`)).statusCode).toBe(204);
    expect((await reserves()).map((x: { balance: string }) => x.balance)).toEqual(['1000.00', '0.00']);
    expect(await get(`/reserves/${b.id}/moves`)).toHaveLength(1);
  });

  it('deleting a buy that a later EUR withdrawal needs is refused', async () => {
    const e = await eur();
    const buy = (await post(`/reserves/${e.id}/fx-buy`, { date: '2026-12-02', eurAmount: '100', brlAmount: '620', source: 'EXTERNAL' })).json();
    await post(`/reserves/${e.id}/moves`, { date: '2026-12-05', kind: 'WITHDRAW', amount: '60' });
    const r = await del(`/reserves/${e.id}/moves/${buy.id}`);
    expect(r.statusCode).toBe(422);
    expect(r.json().error.code).toBe('RESERVE_NEGATIVE');
  });

  it('external money with an account: a RESERVE transaction leaves the account in BRL; deleting it deletes the buy', async () => {
    const e = await eur();
    const acc = (await post('/accounts', { name: 'Itaú', initialBalance: '10000' })).json();
    const r = await post(`/reserves/${e.id}/fx-buy`, { date: '2026-12-02', eurAmount: '500', brlAmount: '3100.50', source: 'EXTERNAL', accountId: acc.id });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ accountId: acc.id, pairedMoveId: null, fromReserveId: null });
    expect((await get('/accounts'))[0].balance).toBe('6899.50');
    const [t] = await get('/transactions?month=2026-12');
    expect(t).toMatchObject({ kind: 'RESERVE', reserveKind: 'FX_BUY', amount: '3100.50', description: 'Compra de euro', reserveMoveId: r.json().id });
    expect((await get('/transactions/summary?month=2026-12')).reserved).toBe('3100.50');
    expect((await del(`/transactions/${t.id}`)).statusCode).toBe(204);
    expect((await get('/accounts'))[0].balance).toBe('10000.00');
    expect((await eur()).balance).toBe('0.00');
  });

  it('validates the source, the currencies and the input', async () => {
    const b = await brl();
    const e = await eur();
    const acc = (await post('/accounts', { name: 'X' })).json();
    const buy = (id: string, body: object) => post(`/reserves/${id}/fx-buy`, { date: '2026-12-02', eurAmount: '10', brlAmount: '62', ...body });
    expect((await buy(b.id, { source: 'EXTERNAL' })).json().error.code).toBe('RESERVE_NOT_EUR');
    expect((await buy(e.id, { source: 'BRL_RESERVE', fromReserveId: e.id })).json().error.code).toBe('RESERVE_NOT_BRL');
    expect((await buy(e.id, { source: 'BRL_RESERVE' })).statusCode).toBe(400);
    expect((await buy(e.id, { source: 'BRL_RESERVE', fromReserveId: b.id, accountId: acc.id })).statusCode).toBe(400);
    expect((await buy(e.id, { source: 'EXTERNAL', fromReserveId: b.id })).statusCode).toBe(400);
    expect((await buy(e.id, { source: 'EXTERNAL', eurAmount: '0' })).statusCode).toBe(400);
    expect((await buy('00000000-0000-4000-8000-000000000000', { source: 'EXTERNAL' })).statusCode).toBe(404);
    const viaMoves = await post(`/reserves/${e.id}/moves`, { date: '2026-12-02', kind: 'DEPOSIT', amount: '10', accountId: acc.id });
    expect(viaMoves.json().error.code).toBe('RESERVE_NOT_BRL'); // euros never leave an account as BRL without a rate
  });
});

describe('GET /reserves/fx/summary', () => {
  it('weighted average cost, today\'s value and gain; buys newest first', async () => {
    expect(await get('/reserves/fx/summary')).toMatchObject({ reserveId: null, eurBalance: '0.00', buys: [], stale: false });
    const b = await brl();
    const e = await eur();
    await post(`/reserves/${b.id}/moves`, { date: '2026-12-01', kind: 'DEPOSIT', amount: '20000' });
    await post(`/reserves/${e.id}/fx-buy`, { date: '2026-12-02', eurAmount: '1000', brlAmount: '6000', source: 'BRL_RESERVE', fromReserveId: b.id });
    await post(`/reserves/${e.id}/fx-buy`, { date: '2026-12-03', eurAmount: '1000', brlAmount: '6400', source: 'EXTERNAL' });
    await post(`/reserves/${e.id}/moves`, { date: '2026-12-04', kind: 'WITHDRAW', amount: '500' });
    const s = await get('/reserves/fx/summary');
    expect(s).toMatchObject({
      reserveId: e.id, eurBalance: '1500.00', brlPaid: '9300.00', avgRate: '6.200000', todayRate: '6.200000',
      valueBrl: '9300.00', gainBrl: '0.00', gainPct: 0, stale: false,
    });
    expect(s.buys.map((x: { date: string; source: string; fromReserveId: string | null }) => [x.date, x.source, x.fromReserveId]))
      .toEqual([['2026-12-03', 'EXTERNAL', null], ['2026-12-02', 'BRL_RESERVE', b.id]]);
  });

  it('without a quote: value and gain are null and stale is set', async () => {
    const e = await eur();
    await post(`/reserves/${e.id}/fx-buy`, { date: '2026-12-02', eurAmount: '100', brlAmount: '600', source: 'EXTERNAL' });
    eurBid = null;
    await resetQuotes();
    expect(await get('/reserves/fx/summary')).toMatchObject({ eurBalance: '100.00', brlPaid: '600.00', todayRate: null, valueBrl: null, gainBrl: null, stale: true });
  });
});

const resetQuotes = async () => {
  const { prisma } = await import('../../shared/db/prisma.js');
  await prisma.quote.deleteMany();
};

describe('Spain goal with euros', () => {
  it('counts BRL + EUR × today\'s quote, with the parts', async () => {
    const b = await brl();
    const e = await eur();
    await post(`/reserves/${b.id}/moves`, { date: T, kind: 'DEPOSIT', amount: '5000' });
    await post(`/reserves/${e.id}/fx-buy`, { date: T, eurAmount: '500', brlAmount: '3000', source: 'BRL_RESERVE', fromReserveId: b.id });
    const g = await spainGoal();
    expect(g.current).toBe(5100); // 2000 BRL + 500 € × 6.2
    expect(g.reserve).toEqual({ brl: '2000.00', eur: '500.00', eurRate: '6.200000', eurInBrl: '3100.00', stale: false });
  });

  it('without a quote: only BRL counts and the goal is marked stale', async () => {
    const b = await brl();
    const e = await eur();
    await post(`/reserves/${b.id}/moves`, { date: T, kind: 'DEPOSIT', amount: '5000' });
    await post(`/reserves/${e.id}/fx-buy`, { date: T, eurAmount: '500', brlAmount: '3000', source: 'BRL_RESERVE', fromReserveId: b.id });
    eurBid = null;
    await resetQuotes();
    const g = await spainGoal();
    expect(g.current).toBe(2000);
    expect(g.reserve).toMatchObject({ brl: '2000.00', eur: '500.00', eurRate: null, eurInBrl: null, stale: true });
  });

  it('milestones see BRL + EUR: an external euro buy can cross 10%', async () => {
    const b = await brl();
    const e = await eur(); // target 70000
    await post(`/reserves/${b.id}/moves`, { date: T, kind: 'DEPOSIT', amount: '6000' });
    const r = await post(`/reserves/${e.id}/fx-buy`, { date: T, eurAmount: '200', brlAmount: '1200', source: 'EXTERNAL' }); // + 1240
    expect(r.json().milestone).toEqual({ pct: 10 });
    // A BRL deposit after that already counts the euros: 7240 + 6760 = 14000 → 20%.
    expect((await post(`/reserves/${b.id}/moves`, { date: T, kind: 'DEPOSIT', amount: '6760' })).json().milestone).toEqual({ pct: 20 });
  });
});

describe('GET /reserves/summary', () => {
  it('monthlyDepositStreak counts months with a deposit or an euro buy (withdrawals do not count)', async () => {
    expect(await get('/reserves/summary')).toEqual({ monthlyDepositStreak: 0 });
    const b = await brl();
    const e = await eur();
    const m = (k: number) => { const d = new Date(`${T.slice(0, 7)}-15T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - k); return d.toISOString().slice(0, 10); };
    await post(`/reserves/${b.id}/moves`, { date: m(3), kind: 'DEPOSIT', amount: '100' });
    await post(`/reserves/${e.id}/fx-buy`, { date: m(2), eurAmount: '1', brlAmount: '6', source: 'EXTERNAL' });
    await post(`/reserves/${b.id}/moves`, { date: m(1), kind: 'DEPOSIT', amount: '100' });
    await post(`/reserves/${b.id}/moves`, { date: m(0) > T ? T : m(0), kind: 'WITHDRAW', amount: '1' });
    expect(await get('/reserves/summary')).toEqual({ monthlyDepositStreak: 3 }); // this month only withdrew: ends last month
  });
});
