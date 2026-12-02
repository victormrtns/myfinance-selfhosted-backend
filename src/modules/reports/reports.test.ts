import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import { prisma } from '../../shared/db/prisma.js';
import { monthlyReport, monthsEndingAt, type ReportTx } from './reports.js';

const food = { id: 'c1', name: 'Alimentação', color: '#111111' };
const home = { id: 'c2', name: 'Moradia', color: '#222222' };
const inc = (month: string, amount: string): ReportTx => ({ kind: 'INCOME', month, amount, category: null });
const exp = (month: string, amount: string, category: typeof food | null = food): ReportTx => ({ kind: 'EXPENSE', month, amount, category });

describe('monthsEndingAt', () => {
  it('six months, oldest first, across the year', () => {
    expect(monthsEndingAt('2027-02')).toEqual(['2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02']);
  });
});

describe('monthlyReport', () => {
  it.each([
    ['empty month', [], { income: '0.00', expenses: '0.00', balance: '0.00' }],
    ['income minus expenses', [inc('2026-05', '5000'), exp('2026-05', '1200.50'), exp('2026-05', '300', home)], { income: '5000.00', expenses: '1500.50', balance: '3499.50' }],
    ['negative balance', [inc('2026-05', '100'), exp('2026-05', '250')], { income: '100.00', expenses: '250.00', balance: '-150.00' }],
    ['other months do not leak in', [inc('2026-04', '999'), exp('2026-06', '999'), exp('2026-05', '10')], { income: '0.00', expenses: '10.00', balance: '-10.00' }],
  ] as const)('%s', (_, txs, expected) => {
    expect(monthlyReport(txs, '2026-05')).toMatchObject({ month: '2026-05', ...expected });
  });

  it('groups the month by category, biggest first, with share of expenses; uncategorized included', () => {
    const r = monthlyReport([exp('2026-05', '10', food), exp('2026-05', '30', home), exp('2026-05', '10', null), exp('2026-04', '500', food)], '2026-05');
    expect(r.byCategory).toEqual([
      { categoryId: 'c2', name: 'Moradia', color: '#222222', amount: '30.00', pct: 0.6 },
      { categoryId: 'c1', name: 'Alimentação', color: '#111111', amount: '10.00', pct: 0.2 },
      { categoryId: null, name: 'Sem categoria', color: '#8A8A8A', amount: '10.00', pct: 0.2 },
    ]);
  });

  it('evolution covers the 6 months ending at the month, zeros included, older months ignored', () => {
    const r = monthlyReport([inc('2025-12', '1'), inc('2026-01', '100'), exp('2026-03', '40'), inc('2026-06', '10'), exp('2026-07', '1')], '2026-06');
    expect(r.evolution).toEqual([
      { month: '2026-01', income: '100.00', expenses: '0.00', balance: '100.00' },
      { month: '2026-02', income: '0.00', expenses: '0.00', balance: '0.00' },
      { month: '2026-03', income: '0.00', expenses: '40.00', balance: '-40.00' },
      { month: '2026-04', income: '0.00', expenses: '0.00', balance: '0.00' },
      { month: '2026-05', income: '0.00', expenses: '0.00', balance: '0.00' },
      { month: '2026-06', income: '10.00', expenses: '0.00', balance: '10.00' },
    ]);
  });
});

describe('GET /reports/monthly', async () => {
  const app = await buildTestApp();
  afterAll(() => app.close());
  beforeEach(resetDb);
  const h = authHeader();
  const req = (method: 'GET' | 'POST', url: string, payload?: object) => app.inject({ method, url, headers: h, payload });
  const report = async (month: string) => (await req('GET', `/reports/monthly?month=${month}`)).json();
  const tx = async (payload: object) => {
    const r = await req('POST', '/transactions', { date: '2026-01-10', description: 'x', ...payload });
    expect(r.statusCode).toBe(201);
  };

  it('empty month: zeros, no categories, six zero months', async () => {
    const r = await report('2026-01');
    expect(r).toMatchObject({ month: '2026-01', income: '0.00', expenses: '0.00', balance: '0.00', byCategory: [] });
    expect(r.evolution.map((e: { month: string }) => e.month)).toEqual(['2025-08', '2025-09', '2025-10', '2025-11', '2025-12', '2026-01']);
  });

  it('transfers, reserve moves and invoice payments stay out; installments count in their invoice month like the budget', async () => {
    const cats = (await req('GET', '/categories?kind=EXPENSE')).json() as { id: string; name: string }[];
    const food = cats.find((c) => c.name === 'Alimentação')!, fun = cats.find((c) => c.name === 'Lazer')!;
    const salary = (await req('GET', '/categories?kind=INCOME')).json()[0];
    const a = (await req('POST', '/accounts', { name: 'A', initialBalance: '10000' })).json();
    const b = (await req('POST', '/accounts', { name: 'B' })).json();
    const card = (await req('POST', '/cards', { name: 'Visa', closingDay: 5, dueDay: 12 })).json();
    await tx({ accountId: a.id, kind: 'INCOME', amount: '5000', categoryId: salary.id });
    await tx({ accountId: a.id, kind: 'EXPENSE', amount: '80', categoryId: food.id });
    await tx({ cardId: card.id, kind: 'EXPENSE', amount: '50', categoryId: fun.id, date: '2026-01-31' }); // single purchase: month of its date
    await tx({ cardId: card.id, kind: 'EXPENSE', amount: '300', categoryId: fun.id, date: '2026-01-31', installments: 3 }); // invoices Feb, Mar, Apr
    await tx({ accountId: a.id, toAccountId: b.id, kind: 'TRANSFER', amount: '2000' });
    const { id: reserveId } = (await req('GET', '/reserves')).json()[0];
    await tx({ accountId: a.id, kind: 'RESERVE', amount: '700', reserveId, reserveKind: 'DEPOSIT', description: undefined });
    expect((await req('POST', `/cards/${card.id}/invoices/2026-02/payments`, { fromAccountId: a.id, amount: '150', date: '2026-01-20' })).statusCode).toBe(201);

    const jan = await report('2026-01');
    expect(jan).toMatchObject({ income: '5000.00', expenses: '130.00', balance: '4870.00' });
    expect(jan.byCategory).toEqual([
      { categoryId: food.id, name: 'Alimentação', color: expect.any(String), amount: '80.00', pct: 0.6154 },
      { categoryId: fun.id, name: 'Lazer', color: expect.any(String), amount: '50.00', pct: 0.3846 },
    ]);
    const apr = await report('2026-04');
    expect(apr.evolution.map((e: { month: string; expenses: string }) => [e.month, e.expenses])).toEqual([
      ['2025-11', '0.00'], ['2025-12', '0.00'], ['2026-01', '130.00'], ['2026-02', '100.00'], ['2026-03', '100.00'], ['2026-04', '100.00'],
    ]);
    for (const m of ['2026-01', '2026-02', '2026-03', '2026-04']) {
      expect((await report(m)).expenses).toBe((await req('GET', `/budget?month=${m}`)).json().spent); // both agree on what is spend
    }
  });

  it("another user's transactions never show", async () => {
    const other = await prisma.user.create({ data: { email: 'other@example.com', firebaseUid: 'uid-other' } });
    const acc = await prisma.account.create({ data: { userId: other.id, name: 'X' } });
    await prisma.transaction.createMany({ data: [
      { userId: other.id, accountId: acc.id, kind: 'INCOME', amount: '999', date: new Date('2026-01-10'), description: 'x' },
      { userId: other.id, accountId: acc.id, kind: 'EXPENSE', amount: '99', date: new Date('2026-01-10'), description: 'x' },
    ] });
    expect(await report('2026-01')).toMatchObject({ income: '0.00', expenses: '0.00', byCategory: [] });
  });

  it('defaults to the current month and validates it', async () => {
    expect((await req('GET', '/reports/monthly')).json().month).toMatch(/^\d{4}-\d{2}$/);
    expect((await req('GET', '/reports/monthly?month=2026-13')).statusCode).toBe(400);
  });
});
