import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import { todayLocal } from '../../shared/dates.js';

const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);

const h = authHeader();
const post = (payload: object) => app.inject({ method: 'POST', url: '/transactions', headers: h, payload });
const get = async (q: string) => (await app.inject({ method: 'GET', url: `/transactions${q}`, headers: h })).json();
const account = async (name = 'Nubank') => (await app.inject({ method: 'POST', url: '/accounts', headers: h, payload: { name } })).json();
const category = async (kind: string, name: string) =>
  (await app.inject({ method: 'GET', url: `/categories?kind=${kind}`, headers: h })).json().find((c: { name: string }) => c.name === name);
const spain = async () => (await app.inject({ method: 'GET', url: '/reserves', headers: h })).json()[0];

describe('transactions', () => {
  it('creates and lists with names, newest first, filtered', async () => {
    const acc = await account();
    const food = await category('EXPENSE', 'Alimentação');
    const r = await post({ accountId: acc.id, kind: 'EXPENSE', amount: '42.90', date: '2026-12-02', description: 'iFood', categoryId: food.id, note: 'pizza' });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({
      id: r.json().id, accountId: acc.id, accountName: 'Nubank', cardId: null, cardName: null, invoiceMonth: null, bookingMonth: '2026-12', categoryId: food.id, categoryName: 'Alimentação', categoryColor: food.color,
      kind: 'EXPENSE', amount: '42.90', date: '2026-12-02', description: 'iFood', note: 'pizza', reserveMoveId: null, reserveKind: null, toAccountId: null, toAccountName: null,
      installmentGroupId: null, installmentNumber: null, installmentCount: null, recurrenceId: null,
    });
    await post({ accountId: acc.id, kind: 'INCOME', amount: '5000', date: '2026-12-01', description: 'Salário' });
    await post({ accountId: acc.id, kind: 'INCOME', amount: '1', date: '2026-11-30', description: 'Novembro' });
    expect((await get('?month=2026-12')).map((t: { description: string }) => t.description)).toEqual(['iFood', 'Salário']);
    expect(await get('?month=2026-12&kind=INCOME')).toHaveLength(1);
    expect(await get(`?categoryId=${food.id}`)).toHaveLength(1);
    expect(await get(`?accountId=${acc.id}`)).toHaveLength(3);
  });

  it('category must match the kind; archived account refuses new entries', async () => {
    const acc = await account();
    const salary = await category('INCOME', 'Salário');
    const bad = await post({ accountId: acc.id, kind: 'EXPENSE', amount: '1', date: '2026-12-01', description: 'x', categoryId: salary.id });
    expect(bad.statusCode).toBe(400);
    await app.inject({ method: 'PATCH', url: `/accounts/${acc.id}`, headers: h, payload: { archived: true } });
    const r = await post({ accountId: acc.id, kind: 'EXPENSE', amount: '1', date: '2026-12-01', description: 'x' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('ACCOUNT_ARCHIVED');
  });

  it('refuses an archived category on POST and PATCH', async () => {
    const acc = await account();
    const cat = await category('EXPENSE', 'Mercado');
    const t = (await post({ accountId: acc.id, kind: 'EXPENSE', amount: '1', date: '2026-12-01', description: 'x' })).json();
    await app.inject({ method: 'PATCH', url: `/categories/${cat.id}`, headers: h, payload: { archived: true } });
    const r = await post({ accountId: acc.id, kind: 'EXPENSE', amount: '1', date: '2026-12-01', description: 'x', categoryId: cat.id });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('CATEGORY_ARCHIVED');
    const p = await app.inject({ method: 'PATCH', url: `/transactions/${t.id}`, headers: h, payload: { categoryId: cat.id } });
    expect(p.statusCode).toBe(409);
    expect(p.json().error.code).toBe('CATEGORY_ARCHIVED');
  });

  it('validates input', async () => {
    const acc = await account();
    const base = { accountId: acc.id, kind: 'EXPENSE', amount: '1', date: '2026-12-01', description: 'x' };
    for (const p of [{ amount: '0' }, { amount: '1,5' }, { date: '2026-02-30' }, { description: '' }, { kind: 'RESERVE' }, { kind: 'EXPENSE', reserveId: acc.id }]) {
      expect((await post({ ...base, ...p })).statusCode).toBe(400);
    }
    expect((await post({ ...base, accountId: '00000000-0000-4000-8000-000000000000' })).statusCode).toBe(404);
  });

  it('patches a normal transaction; refuses editing a RESERVE one', async () => {
    const acc = await account();
    const other = await account('Inter');
    const t = (await post({ accountId: acc.id, kind: 'EXPENSE', amount: '10', date: '2026-12-01', description: 'Uber' })).json();
    const r = await app.inject({ method: 'PATCH', url: `/transactions/${t.id}`, headers: h, payload: { amount: '12.30', accountId: other.id, note: null } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ amount: '12.30', accountId: other.id, accountName: 'Inter', description: 'Uber' });
    const salary = await category('INCOME', 'Salário');
    expect((await app.inject({ method: 'PATCH', url: `/transactions/${t.id}`, headers: h, payload: { categoryId: salary.id } })).statusCode).toBe(400);

    const { id: reserveId } = await spain();
    const rt = (await post({ accountId: acc.id, kind: 'RESERVE', amount: '100', date: '2026-12-01', reserveId, reserveKind: 'DEPOSIT' })).json();
    const e = await app.inject({ method: 'PATCH', url: `/transactions/${rt.id}`, headers: h, payload: { amount: '5' } });
    expect(e.statusCode).toBe(409);
    expect(e.json().error.code).toBe('EDIT_IN_RESERVE');
  });

  it('RESERVE goes through the reserve: creates the move, returns milestone, deleting removes the move', async () => {
    const acc = await account();
    const { id: reserveId } = await spain();
    const r = await post({ accountId: acc.id, kind: 'RESERVE', amount: '7000', date: todayLocal(), reserveId, reserveKind: 'DEPOSIT' });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ kind: 'RESERVE', reserveKind: 'DEPOSIT', amount: '7000.00', description: 'Reserva Espanha', categoryId: null, milestone: { pct: 10 } });
    expect((await spain()).balance).toBe('7000.00');
    const goals = (await app.inject({ method: 'GET', url: '/goals', headers: h })).json().goals;
    expect(goals.find((g: { kind: string }) => g.kind === 'SPAIN_RESERVE').current).toBe(7000);

    const w = await post({ accountId: acc.id, kind: 'RESERVE', amount: '7000.01', date: todayLocal(), reserveId, reserveKind: 'WITHDRAW' });
    expect(w.statusCode).toBe(422);
    expect(w.json().error.code).toBe('RESERVE_NEGATIVE');

    expect((await app.inject({ method: 'DELETE', url: `/transactions/${r.json().id}`, headers: h })).statusCode).toBe(204);
    expect((await spain()).balance).toBe('0.00');
    expect((await app.inject({ method: 'GET', url: `/reserves/${reserveId}/moves`, headers: h })).json()).toHaveLength(0);
  });

  it('deleting a RESERVE deposit that a later withdrawal needs is refused', async () => {
    const acc = await account();
    const { id: reserveId } = await spain();
    const dep = (await post({ accountId: acc.id, kind: 'RESERVE', amount: '500', date: '2026-12-01', reserveId, reserveKind: 'DEPOSIT' })).json();
    await post({ accountId: acc.id, kind: 'RESERVE', amount: '300', date: '2026-12-05', reserveId, reserveKind: 'WITHDRAW' });
    const r = await app.inject({ method: 'DELETE', url: `/transactions/${dep.id}`, headers: h });
    expect(r.statusCode).toBe(422);
    expect(r.json().error.code).toBe('RESERVE_NEGATIVE');
  });

  it('deletes a normal transaction; 404 for unknown', async () => {
    const acc = await account();
    const t = (await post({ accountId: acc.id, kind: 'INCOME', amount: '1', date: '2026-12-01', description: 'x' })).json();
    expect((await app.inject({ method: 'DELETE', url: `/transactions/${t.id}`, headers: h })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/transactions/${t.id}`, headers: h })).statusCode).toBe(404);
  });

  it('summary: income, expense (no RESERVE), reserved, savings rate, categories and streak', async () => {
    const acc = await account();
    const { id: reserveId } = await spain();
    const food = await category('EXPENSE', 'Alimentação');
    await post({ accountId: acc.id, kind: 'INCOME', amount: '1000', date: '2026-10-05', description: 'out' });
    await post({ accountId: acc.id, kind: 'INCOME', amount: '1000', date: '2026-11-05', description: 'nov' });
    await post({ accountId: acc.id, kind: 'EXPENSE', amount: '200', date: '2026-11-06', description: 'nov', categoryId: food.id });
    await post({ accountId: acc.id, kind: 'RESERVE', amount: '500', date: '2026-11-07', reserveId, reserveKind: 'DEPOSIT' });
    const r = await app.inject({ method: 'GET', url: '/transactions/summary?month=2026-11', headers: h });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({
      income: '1000.00', expense: '200.00', reserved: '500.00', net: '300.00', savingsRate: 0.5,
      byCategory: [{ categoryId: food.id, name: 'Alimentação', color: food.color, total: '200.00' }],
      positiveMonthsStreak: 2,
    });
    expect((await app.inject({ method: 'GET', url: '/transactions/summary?month=2026-13', headers: h })).statusCode).toBe(400);
  });
});
