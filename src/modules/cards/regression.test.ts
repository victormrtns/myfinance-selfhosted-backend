import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';

// Sprint 4 regression: a dataset in the pre-card style must keep the exact same balances and summary.
// The first test was written and run green BEFORE the cards migration/code existed.
const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);

const h = authHeader();
const call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, headers: h, payload });
const json = async (method: 'GET' | 'POST', url: string, payload?: object) => (await call(method, url, payload)).json();

async function oldStyleDataset() {
  const a = await json('POST', '/accounts', { name: 'Nubank', initialBalance: '1000' });
  const b = await json('POST', '/accounts', { name: 'Carteira', type: 'CASH', initialBalance: '-50.50' });
  const food = (await json('GET', '/categories?kind=EXPENSE')).find((c: { name: string }) => c.name === 'Alimentação');
  const spain = (await json('GET', '/reserves'))[0];
  await json('POST', '/transactions', { accountId: a.id, kind: 'INCOME', amount: '5000', date: '2026-12-01', description: 'Salário' });
  await json('POST', '/transactions', { accountId: a.id, kind: 'EXPENSE', amount: '42.90', date: '2026-12-02', description: 'iFood', categoryId: food.id });
  await json('POST', '/transactions', { accountId: b.id, kind: 'EXPENSE', amount: '10', date: '2026-12-03', description: 'Pão' });
  await json('POST', '/transactions', { accountId: a.id, kind: 'RESERVE', amount: '300', date: '2026-12-04', reserveId: spain.id, reserveKind: 'DEPOSIT' });
  await json('POST', `/reserves/${spain.id}/moves`, { accountId: a.id, kind: 'WITHDRAW', amount: '100', date: '2026-12-05' });
  await json('POST', '/transactions', { accountId: a.id, kind: 'EXPENSE', amount: '7', date: '2026-11-30', description: 'Novembro' });
  return { a, b, food, spain };
}

const expectOldNumbers = async (food: { id: string; name: string; color: string }) => {
  const accounts = await json('GET', '/accounts');
  expect(accounts.slice(0, 2).map((x: { name: string; balance: string }) => [x.name, x.balance])).toEqual([['Nubank', '5750.10'], ['Carteira', '-60.50']]);
  expect(await json('GET', '/transactions/summary?month=2026-12')).toMatchObject({
    income: '5000.00', expense: '52.90', reserved: '200.00', net: '4747.10', savingsRate: 0.04,
    byCategory: [
      { categoryId: food.id, name: 'Alimentação', color: food.color, total: '42.90' },
      { categoryId: null, name: 'Sem categoria', color: '#8A8A8A', total: '10.00' },
    ],
  });
  expect((await json('GET', '/reserves'))[0].balance).toBe('200.00');
  expect(await json('GET', '/transactions?month=2026-12')).toHaveLength(5);
};

describe('regression: pre-card data', () => {
  it('keeps balances, summary and reserve identical', async () => {
    const { food } = await oldStyleDataset();
    await expectOldNumbers(food);
  });

  it('cards, purchases and invoice payments from another account leave the old numbers untouched', async () => {
    const { food } = await oldStyleDataset();
    const c = await json('POST', '/accounts', { name: 'Conta nova', initialBalance: '1000' });
    const card = await json('POST', '/cards', { name: 'Visa', closingDay: 10, dueDay: 17, initialDebt: '500' });
    const buy = await call('POST', '/transactions', { cardId: card.id, kind: 'EXPENSE', amount: '250', date: '2026-11-05', description: 'Compra' });
    expect(buy.statusCode).toBe(201);
    const paid = await call('POST', `/cards/${card.id}/invoices/2026-11/payments`, { fromAccountId: c.id, amount: '250', date: '2026-11-12' });
    expect(paid.statusCode).toBe(201);
    await expectOldNumbers(food);
    expect((await json('GET', '/accounts'))[2]).toMatchObject({ name: 'Conta nova', balance: '750.00' });
    // And undoing everything brings the new account back too.
    expect((await call('DELETE', `/transactions/${paid.json().id}`)).statusCode).toBe(204);
    expect((await call('DELETE', `/transactions/${buy.json().id}`)).statusCode).toBe(204);
    expect((await call('DELETE', `/cards/${card.id}`)).statusCode).toBe(204);
    await expectOldNumbers(food);
    expect((await json('GET', '/accounts'))[2].balance).toBe('1000.00');
  });

  it('rows written before the migration (no card columns) read back as before', async () => {
    const { a } = await oldStyleDataset();
    const rows = await json('GET', `/transactions?accountId=${a.id}`);
    expect(rows).toHaveLength(5);
    for (const t of rows) expect(t).toMatchObject({ accountId: a.id, accountName: 'Nubank', cardId: null, cardName: null, invoiceMonth: null });
  });
});
