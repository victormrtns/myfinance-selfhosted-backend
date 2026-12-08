import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import { prisma } from '../../shared/db/prisma.js';
import { budgetFor, budgetStreak, closedMonths, status, type BudgetDef, type Expense } from './budget.js';

const cat = 'c-food';
const def = (month: string, limit: string | null, lines: [string, string][] = []): BudgetDef =>
  ({ month, limit, lines: lines.map(([categoryId, amount]) => ({ categoryId, amount })) });
const exp = (month: string, amount: string, categoryId: string | null = cat): Expense => ({ month, amount, categoryId });

describe('status', () => {
  it.each([
    ['nothing spent', '0', '100', 'OK'],
    ['just under 80%', '79.99', '100', 'OK'],
    ['80% is near', '80', '100', 'NEAR'],
    ['exactly on the limit is near, not over', '100', '100', 'NEAR'],
    ['one cent above is over', '100.01', '100', 'OVER'],
  ] as const)('%s', (_, spent, budget, expected) => expect(status(spent, budget)).toBe(expected));
});

describe('closed months and streak', () => {
  it.each([
    ['no budget: nothing to close', [], [exp('2026-01', '10')], '2026-04-10', [], 0],
    ['on the limit counts as within', [def('2026-01', '100')], [exp('2026-01', '100')], '2026-02-01', [{ month: '2026-01', within: true, under10: false, noOver: false }], 1],
    ['over the cap breaks the month', [def('2026-01', '100')], [exp('2026-01', '100.01')], '2026-02-01', [{ month: '2026-01', within: false, under10: false, noOver: false }], 0],
    ['10% under, category within', [def('2026-01', '100', [[cat, '50']])], [exp('2026-01', '50'), exp('2026-01', '40', null)], '2026-02-15',
      [{ month: '2026-01', within: true, under10: true, noOver: true }], 1],
    ['category over even if the cap holds', [def('2026-01', '1000', [[cat, '50']])], [exp('2026-01', '50.01')], '2026-02-15',
      [{ month: '2026-01', within: true, under10: true, noOver: false }], 1],
  ] as const)('%s', (_, defs, expenses, today, months, streak) => {
    const closed = closedMonths(defs as BudgetDef[], expenses as Expense[], today);
    expect(closed).toEqual(months);
    expect(budgetStreak(closed)).toBe(streak);
  });

  it('month rollover: later months copy the latest budget; the running month is never closed', () => {
    const defs = [def('2026-01', '100'), def('2026-03', '50')];
    expect(budgetFor(defs, '2025-12')).toBeNull();
    expect(budgetFor(defs, '2026-02')?.month).toBe('2026-01');
    expect(budgetFor(defs, '2026-05')?.month).toBe('2026-03');
    const expenses = [exp('2026-01', '90'), exp('2026-02', '100'), exp('2026-03', '60'), exp('2026-04', '50'), exp('2026-05', '1')];
    expect(closedMonths(defs, expenses, '2026-05-31').map((m) => [m.month, m.within])).toEqual([
      ['2026-01', true], ['2026-02', true], ['2026-03', false], ['2026-04', true],
    ]);
    expect(budgetStreak(closedMonths(defs, expenses, '2026-05-31'))).toBe(1);
    expect(budgetStreak(closedMonths(defs, expenses, '2026-03-01'))).toBe(2); // March still running
  });
});

describe('API', async () => {
  const app = await buildTestApp();
  afterAll(() => app.close());
  beforeEach(resetDb);
  const h = authHeader();
  const req = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => app.inject({ method, url, headers: h, payload });
  const categories = async () => (await req('GET', '/categories?kind=EXPENSE')).json() as { id: string; name: string }[];
  const tx = (payload: object) => req('POST', '/transactions', { date: '2026-01-10', description: 'x', ...payload });

  it('without a budget everything is null but spending still shows', async () => {
    const [food] = await categories();
    const acc = (await req('POST', '/accounts', { name: 'Nubank' })).json();
    await tx({ accountId: acc.id, kind: 'EXPENSE', amount: '30', categoryId: food.id });
    const b = (await req('GET', '/budget?month=2026-01')).json();
    expect(b).toMatchObject({ month: '2026-01', inheritedFrom: null, limit: null, spent: '30.00', pct: null, status: null, budgetStreak: 0, lastClosed: null });
    expect(b.lines.find((l: { categoryId: string }) => l.categoryId === food.id)).toMatchObject({ amount: null, spent: '30.00', status: null });
  });

  it('counts expenses and card purchases in their invoice due month; transfers, RESERVE and card payments are not spending', async () => {
    const cats = await categories();
    const food = cats.find((c) => c.name === 'Alimentação')!, fun = cats.find((c) => c.name === 'Lazer')!;
    const a = (await req('POST', '/accounts', { name: 'A', initialBalance: '10000' })).json();
    const b = (await req('POST', '/accounts', { name: 'B' })).json();
    const card = (await req('POST', '/cards', { name: 'Visa', closingDay: 5, dueDay: 12 })).json();
    const put = await req('PUT', '/budget/2026-01', { limit: '1000', lines: [{ categoryId: food.id, amount: '100' }, { categoryId: fun.id, amount: '200' }] });
    expect(put.statusCode).toBe(200);
    await tx({ accountId: a.id, kind: 'EXPENSE', amount: '80', categoryId: food.id });
    await tx({ cardId: card.id, kind: 'EXPENSE', amount: '250', categoryId: fun.id, date: '2026-01-05' }); // closing day: January invoice, due 12/01
    await tx({ accountId: a.id, toAccountId: b.id, kind: 'TRANSFER', amount: '5000' });
    const { id: reserveId } = (await req('GET', '/reserves')).json()[0];
    await tx({ accountId: a.id, kind: 'RESERVE', amount: '700', reserveId, reserveKind: 'DEPOSIT', description: undefined });
    expect((await req('POST', `/cards/${card.id}/invoices/2026-01/payments`, { fromAccountId: a.id, amount: '250', date: '2026-01-20' })).statusCode).toBe(201);
    await tx({ cardId: card.id, kind: 'EXPENSE', amount: '999', categoryId: fun.id, date: '2026-01-06' }); // after closing: February
    const r = (await req('GET', '/budget?month=2026-01')).json();
    expect(r).toMatchObject({ limit: '1000.00', spent: '330.00', pct: 0.33, status: 'OK' });
    const line = (id: string) => r.lines.find((l: { categoryId: string }) => l.categoryId === id);
    expect(line(food.id)).toMatchObject({ amount: '100.00', spent: '80.00', pct: 0.8, status: 'NEAR' });
    expect(line(fun.id)).toMatchObject({ amount: '200.00', spent: '250.00', pct: 1.25, status: 'OVER' });
    expect(r.lines[0].categoryId).toBe(fun.id); // worst first
  });

  it('a month without its own budget copies the previous one; PUT replaces it; streak over closed months', async () => {
    const [food] = await categories();
    const acc = (await req('POST', '/accounts', { name: 'A' })).json();
    await req('PUT', '/budget/2025-01', { limit: '100', lines: [{ categoryId: food.id, amount: '50' }] });
    for (const m of ['2025-01', '2025-02', '2025-03']) await tx({ accountId: acc.id, kind: 'EXPENSE', amount: '60', date: `${m}-05` });
    const feb = (await req('GET', '/budget?month=2025-02')).json();
    expect(feb).toMatchObject({ inheritedFrom: '2025-01', limit: '100.00', spent: '60.00' });
    expect(feb.budgetStreak).toBeGreaterThanOrEqual(3); // every month since is within 100
    expect(feb.lastClosed.within).toBe(true);
    await req('PUT', '/budget/2025-02', { limit: '50', lines: [] }); // February over (60 > 50), March copies it and is over too
    const again = (await req('GET', '/budget?month=2025-03')).json();
    expect(again).toMatchObject({ inheritedFrom: '2025-02', limit: '50.00', status: 'OVER', lines: expect.any(Array) });
    expect(again.lines.every((l: { amount: string | null }) => l.amount === null)).toBe(true);
    expect((await req('GET', '/budget?month=2025-01')).json()).toMatchObject({ inheritedFrom: null, limit: '100.00' });
  });

  it('unlocks the budget medals from closed months and logged days', async () => {
    const [food] = await categories();
    const acc = (await req('POST', '/accounts', { name: 'A' })).json();
    await req('PUT', '/budget/2025-01', { limit: '100', lines: [{ categoryId: food.id, amount: '50' }] });
    for (let d = 1; d <= 30; d++) await tx({ accountId: acc.id, kind: 'EXPENSE', amount: '1', date: `2025-01-${String(d).padStart(2, '0')}`, categoryId: food.id });
    const codes = (await prisma.achievement.findMany()).map((a) => a.code);
    expect(codes).toEqual(expect.arrayContaining(['orcamento-mes-no-azul', 'orcamento-gastou-menos', 'orcamento-sem-estouro', 'orcamento-tudo-registrado']));
  });

  it('validates the body and refuses income categories', async () => {
    const income = (await req('GET', '/categories?kind=INCOME')).json()[0];
    expect((await req('PUT', '/budget/2026-01', { limit: '-1', lines: [] })).statusCode).toBe(400);
    expect((await req('PUT', '/budget/2026-13', { limit: null, lines: [] })).statusCode).toBe(400);
    expect((await req('PUT', '/budget/2026-01', { limit: null, lines: [{ categoryId: income.id, amount: '1' }] })).statusCode).toBe(400);
  });
});
