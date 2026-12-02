import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';

const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);

const h = authHeader();
const req = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, headers: h, payload });
const account = async (name: string, initialBalance = '0') => (await req('POST', '/accounts', { name, initialBalance })).json();
const balances = async () => Object.fromEntries((await req('GET', '/accounts')).json().map((a: { name: string; balance: string }) => [a.name, a.balance]));
const transfer = (from: string, to: string, amount: string, extra: object = {}) =>
  req('POST', '/transactions', { accountId: from, toAccountId: to, kind: 'TRANSFER', amount, date: '2026-12-05', ...extra });

describe('transfers', () => {
  it('one row moves money: origin goes down, destination up, the sum stays', async () => {
    const nu = await account('Nubank', '1000'), inter = await account('Inter', '200');
    const r = await transfer(nu.id, inter.id, '300.50');
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({
      kind: 'TRANSFER', accountId: nu.id, accountName: 'Nubank', toAccountId: inter.id, toAccountName: 'Inter',
      amount: '300.50', description: 'Transferência', categoryId: null, cardId: null,
    });
    expect(await balances()).toEqual({ Nubank: '699.50', Inter: '500.50' });
    // Shows in both statements, once in the full list.
    expect((await req('GET', `/transactions?accountId=${inter.id}`)).json()).toHaveLength(1);
    expect((await req('GET', `/transactions?accountId=${nu.id}`)).json()).toHaveLength(1);
    expect((await req('GET', '/transactions?month=2026-12')).json()).toHaveLength(1);
  });

  it('is neither income nor expense in the summary', async () => {
    const nu = await account('Nubank'), inter = await account('Inter');
    await req('POST', '/transactions', { accountId: nu.id, kind: 'INCOME', amount: '5000', date: '2026-12-01', description: 'Salário' });
    await transfer(nu.id, inter.id, '1000');
    const s = (await req('GET', '/transactions/summary?month=2026-12')).json();
    expect(s).toMatchObject({ income: '5000.00', expense: '0.00', reserved: '0.00', net: '5000.00', byCategory: [] });
  });

  it('edits and deletes keep both balances right', async () => {
    const nu = await account('Nubank', '1000'), inter = await account('Inter'), c6 = await account('C6');
    const t = (await transfer(nu.id, inter.id, '100')).json();
    const p = await req('PATCH', `/transactions/${t.id}`, { amount: '250', toAccountId: c6.id, date: '2026-12-06', note: 'ajuste' });
    expect(p.statusCode).toBe(200);
    expect(p.json()).toMatchObject({ amount: '250.00', toAccountId: c6.id, toAccountName: 'C6', date: '2026-12-06', note: 'ajuste' });
    expect(await balances()).toEqual({ Nubank: '750.00', Inter: '0.00', C6: '250.00' });
    await req('PATCH', `/transactions/${t.id}`, { accountId: inter.id, toAccountId: nu.id });
    expect(await balances()).toEqual({ Nubank: '1250.00', Inter: '-250.00', C6: '0.00' });
    expect((await req('DELETE', `/transactions/${t.id}`)).statusCode).toBe(204);
    expect(await balances()).toEqual({ Nubank: '1000.00', Inter: '0.00', C6: '0.00' });
  });

  it('validates the two accounts', async () => {
    const nu = await account('Nubank'), inter = await account('Inter');
    const card = (await req('POST', '/cards', { name: 'Visa', closingDay: 5, dueDay: 12 })).json();
    expect((await transfer(nu.id, nu.id, '1')).statusCode).toBe(400);
    expect((await req('POST', '/transactions', { accountId: nu.id, kind: 'TRANSFER', amount: '1', date: '2026-12-05' })).statusCode).toBe(400);
    expect((await transfer(nu.id, card.id, '1')).statusCode).toBe(404);
    expect((await req('POST', '/transactions', { accountId: nu.id, toAccountId: inter.id, kind: 'EXPENSE', amount: '1', date: '2026-12-05', description: 'x' })).statusCode).toBe(400);
    const t = (await transfer(nu.id, inter.id, '1')).json();
    expect((await req('PATCH', `/transactions/${t.id}`, { toAccountId: nu.id })).statusCode).toBe(400);
    expect((await req('PATCH', `/transactions/${t.id}`, { kind: 'EXPENSE' })).statusCode).toBe(400);
    await req('PATCH', `/accounts/${inter.id}`, { archived: true });
    expect((await transfer(nu.id, inter.id, '1')).json().error.code).toBe('ACCOUNT_ARCHIVED');
    // An account that received a transfer has history: it cannot be deleted.
    expect((await req('DELETE', `/accounts/${inter.id}`)).json().error.code).toBe('ACCOUNT_HAS_TRANSACTIONS');
  });
});
