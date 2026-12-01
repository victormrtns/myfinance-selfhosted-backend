import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';

const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);

const h = authHeader();
const create = (payload: object) => app.inject({ method: 'POST', url: '/accounts', headers: h, payload });
const list = async () => (await app.inject({ method: 'GET', url: '/accounts', headers: h })).json();
const tx = (payload: object) => app.inject({ method: 'POST', url: '/transactions', headers: h, payload });

describe('accounts', () => {
  it('creates and lists accounts with their balance', async () => {
    const r = await create({ name: 'Nubank', initialBalance: '1500.25' });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ name: 'Nubank', type: 'CHECKING', initialBalance: '1500.25', archived: false, balance: '1500.25' });
    await tx({ accountId: r.json().id, kind: 'EXPENSE', amount: '500', date: '2026-12-01', description: 'Mercado' });
    expect(await list()).toEqual([{ id: r.json().id, name: 'Nubank', type: 'CHECKING', initialBalance: '1500.25', archived: false, balance: '1000.25' }]);
  });

  it('patches and archives', async () => {
    const { id } = (await create({ name: 'Carteira', type: 'CASH' })).json();
    const r = await app.inject({ method: 'PATCH', url: `/accounts/${id}`, headers: h, payload: { name: 'Dinheiro', archived: true } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ name: 'Dinheiro', type: 'CASH', archived: true, balance: '0.00' });
  });

  it('deletes an empty account; refuses one with transactions', async () => {
    const a = (await create({ name: 'A' })).json();
    const b = (await create({ name: 'B' })).json();
    await tx({ accountId: b.id, kind: 'INCOME', amount: '10', date: '2026-12-01', description: 'Pix' });
    expect((await app.inject({ method: 'DELETE', url: `/accounts/${a.id}`, headers: h })).statusCode).toBe(204);
    const r = await app.inject({ method: 'DELETE', url: `/accounts/${b.id}`, headers: h });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('ACCOUNT_HAS_TRANSACTIONS');
  });

  it('validates and isolates users', async () => {
    expect((await create({ name: '' })).statusCode).toBe(400);
    expect((await create({ name: 'X', type: 'CRYPTO' })).statusCode).toBe(400);
    expect((await create({ name: 'X', initialBalance: '1,50' })).statusCode).toBe(400);
    const r = await app.inject({ method: 'PATCH', url: '/accounts/00000000-0000-4000-8000-000000000000', headers: h, payload: { name: 'Y' } });
    expect(r.statusCode).toBe(404);
  });
});
