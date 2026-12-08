import { describe, it, expect, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';

const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);
afterEach(() => vi.useRealTimers());

const h = authHeader();
const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, headers: h, payload });
const json = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) => (await call(method, url, payload)).json();
// Closes on the 10th, due on the 17th.
const card = () => json('POST', '/cards', { name: 'Visa', closingDay: 10, dueDay: 17, limit: '5000' });
const buy = (cardId: string, date: string, amount: string, installments: number) =>
  call('POST', '/transactions', { cardId, kind: 'EXPENSE', amount, date, description: 'Notebook', installments });
const rows = async (cardId: string) => (await json('GET', `/transactions?cardId=${cardId}`))
  .sort((a: { installmentNumber: number }, b: { installmentNumber: number }) => a.installmentNumber - b.installmentNumber)
  .map((t: { amount: string; date: string; invoiceMonth: string; installmentNumber: number; installmentCount: number }) =>
    [t.installmentNumber, t.installmentCount, t.amount, t.date, t.invoiceMonth]);

describe('installments', () => {
  it('one row per invoice from the purchase invoice, odd cents on the 1st, across the year turn', async () => {
    const c = await card();
    const r = await buy(c.id, '2026-11-25', '1000', 3); // after closing → December invoice
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ installmentNumber: 1, installmentCount: 3, amount: '333.34', invoiceMonth: '2026-12' });
    expect(await rows(c.id)).toEqual([
      [1, 3, '333.34', '2026-11-25', '2026-12'],
      [2, 3, '333.33', '2026-12-25', '2027-01'],
      [3, 3, '333.33', '2027-01-25', '2027-02'],
    ]);
    // The limit counts the whole purchase; each invoice gets one installment.
    expect(await json('GET', '/cards')).toMatchObject([{ currentDebt: '1000.00', availableLimit: '4000.00' }]);
    const inv = await json('GET', `/cards/${c.id}/invoices?from=2026-12&to=2027-02`);
    expect(inv.map((i: { purchases: string }) => i.purchases)).toEqual(['333.34', '333.33', '333.33']);
    const jan = await json('GET', `/cards/${c.id}/invoices/2027-01`);
    expect(jan.items).toMatchObject([{ description: 'Notebook', installmentNumber: 2, installmentCount: 3 }]);
    expect((await json('GET', '/debts')).total).toBe('1000.00');
  });

  it('a purchase on the closing day starts on that month invoice; day 31 clamps in February', async () => {
    const c = await card();
    await buy(c.id, '2026-12-10', '90', 3);
    expect((await rows(c.id)).map((x: unknown[]) => x[4])).toEqual(['2026-12', '2027-01', '2027-02']);
    await resetDb();
    const d = await card();
    await buy(d.id, '2027-01-31', '20', 2);
    expect(await rows(d.id)).toEqual([[1, 2, '10.00', '2027-01-31', '2027-02'], [2, 2, '10.00', '2027-02-28', '2027-03']]);
  });

  it('the budget counts each installment and single purchase in its invoice due month', async () => {
    const c = await card();
    await buy(c.id, '2026-11-25', '300', 3);
    await call('POST', '/transactions', { cardId: c.id, kind: 'EXPENSE', amount: '50', date: '2026-11-25', description: 'Mercado' });
    const spent = async (m: string) => (await json('GET', `/budget?month=${m}`)).spent;
    expect([await spent('2026-11'), await spent('2026-12'), await spent('2027-01'), await spent('2027-02')]).toEqual(['0.00', '150.00', '100.00', '100.00']); // the single purchase is on the December invoice too
  });

  it('deleting drops the installments still to come; billed ones stay', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-05T12:00:00Z')); // open invoice: 2027-01
    const c = await card();
    const t = (await buy(c.id, '2026-11-25', '1000', 3)).json();
    expect((await call('DELETE', `/transactions/${t.id}`)).statusCode).toBe(204);
    expect(await rows(c.id)).toEqual([[1, 3, '333.34', '2026-11-25', '2026-12']]);
    expect(await json('GET', '/cards')).toMatchObject([{ currentDebt: '333.34' }]);
    expect((await call('DELETE', `/transactions/${t.id}`)).statusCode).toBe(409); // only billed left
  });

  it('validates: card EXPENSE only, and an installment keeps its date and card', async () => {
    const c = await card();
    const acc = await json('POST', '/accounts', { name: 'Nubank' });
    expect((await call('POST', '/transactions', { accountId: acc.id, kind: 'EXPENSE', amount: '10', date: '2026-12-01', description: 'x', installments: 2 })).statusCode).toBe(400);
    expect((await call('POST', '/transactions', { cardId: c.id, kind: 'INCOME', amount: '10', date: '2026-12-01', description: 'x', installments: 2 })).statusCode).toBe(400);
    const t = (await buy(c.id, '2026-12-01', '10', 2)).json();
    expect((await call('PATCH', `/transactions/${t.id}`, { date: '2026-12-02' })).statusCode).toBe(409);
    expect((await call('PATCH', `/transactions/${t.id}`, { cardId: c.id, date: t.date, kind: 'EXPENSE', description: 'Notebook Dell', amount: '6' })).json()).toMatchObject({ description: 'Notebook Dell', amount: '6.00' });
  });
});
