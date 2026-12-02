import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';

const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);

const h = authHeader();
const get = async (q = '') => (await app.inject({ method: 'GET', url: `/categories${q}`, headers: h })).json();

describe('categories', () => {
  it('seeds the defaults once, on the first read', async () => {
    const [a, b] = await Promise.all([get(), get()]);
    expect(a).toHaveLength(14);
    expect(b).toHaveLength(14);
    const expense = await get('?kind=EXPENSE');
    expect(expense.map((c: { name: string }) => c.name)).toContain('Alimentação');
    expect(expense.every((c: { kind: string }) => c.kind === 'EXPENSE')).toBe(true);
    expect((await get('?kind=INCOME')).map((c: { name: string }) => c.name).sort()).toEqual(['Freela', 'Outros', 'Rendimentos', 'Salário']);
  });

  it('a renamed default is not re-created', async () => {
    const mercado = (await get('?kind=EXPENSE')).find((c: { name: string }) => c.name === 'Mercado');
    const r = await app.inject({ method: 'PATCH', url: `/categories/${mercado.id}`, headers: h, payload: { name: 'Supermercado', color: '#00AA00' } });
    expect(r.json()).toMatchObject({ name: 'Supermercado', color: '#00AA00', kind: 'EXPENSE', archived: false });
    expect((await get()).map((c: { name: string }) => c.name)).not.toContain('Mercado');
  });

  it('creates; rejects RESERVE kind, bad color and duplicates', async () => {
    await get();
    const post = (payload: object) => app.inject({ method: 'POST', url: '/categories', headers: h, payload });
    const r = await post({ name: 'Pets', kind: 'EXPENSE' });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ name: 'Pets', kind: 'EXPENSE', color: '#A50F25', archived: false });
    expect((await post({ name: 'X', kind: 'RESERVE' })).statusCode).toBe(400);
    expect((await post({ name: 'X', kind: 'EXPENSE', color: 'red' })).statusCode).toBe(400);
    expect((await post({ name: 'Pets', kind: 'EXPENSE' })).statusCode).toBe(409);
    const arch = await app.inject({ method: 'PATCH', url: `/categories/${r.json().id}`, headers: h, payload: { archived: true } });
    expect(arch.json().archived).toBe(true);
  });
});
