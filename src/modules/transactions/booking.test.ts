import { describe, it, expect, afterAll, beforeEach } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import { bookingMonth } from './booking.js';

const card = (closingDay: number, dueDay: number) => ({ type: 'CREDIT_CARD', closingDay, dueDay });
const santander = card(5, 10), nubank = card(20, 26), late = card(28, 5);
const checking = { type: 'CHECKING', closingDay: null, dueDay: null };

describe('bookingMonth', () => {
  it.each([
    ['Santander 5/10: after closing → January invoice', santander, '2026-12-07', null, '2027-01'],
    ['Santander 5/10: on the closing day → December', santander, '2026-12-05', null, '2026-12'],
    ['Nubank 20/26: before closing → same month', nubank, '2026-12-15', null, '2026-12'],
    ['Nubank 20/26: after closing → next month', nubank, '2026-12-21', null, '2027-01'],
    ['closes 28, due 5: the December invoice is due 05/01', late, '2026-12-20', null, '2027-01'],
    ['closes 28, due 5: after closing → January invoice, due 05/02', late, '2026-12-29', null, '2027-02'],
    ['installment: stored invoiceMonth wins over the date', santander, '2026-12-01', '2027-02', '2027-02'],
    ['installment on a late-due card: invoice + 1', late, '2026-12-01', '2027-02', '2027-03'],
    ['workaround entry dated 01/01 stays in January', santander, '2027-01-01', null, '2027-01'],
    ['checking account: month of the date', checking, '2026-12-31', null, '2026-12'],
  ])('%s', (_, account, date, invoiceMonth, expected) => {
    expect(bookingMonth({ account, date, invoiceMonth })).toBe(expected);
  });

  it('accepts a DB Date (a refund is booked the same way as a purchase)', () => {
    expect(bookingMonth({ account: santander, date: new Date('2026-12-07T00:00:00Z') })).toBe('2027-01');
  });
});

const app = await buildTestApp();
afterAll(() => app.close());

describe('booking month across the API (FIN-10)', () => {
  beforeEach(resetDb);
  const h = authHeader();
  const post = async (url: string, payload: object) => {
    const r = await app.inject({ method: 'POST', url, headers: h, payload });
    expect(r.statusCode, r.body).toBe(201);
    return r.json();
  };
  const get = async (url: string) => (await app.inject({ method: 'GET', url, headers: h })).json();

  it('summary, budget and monthly report agree on every month; the Extrato lists by booking month', async () => {
    const acc = await post('/accounts', { name: 'Conta' });
    const san = await post('/cards', { name: 'Santander', closingDay: 5, dueDay: 10, limit: '9000' });
    const late = await post('/cards', { name: 'Late', closingDay: 28, dueDay: 5, limit: '9000' });
    const tx = (o: object) => post('/transactions', { description: 'x', ...o });
    await tx({ accountId: acc.id, kind: 'EXPENSE', amount: '100', date: '2026-11-15' }); // Nov
    await tx({ accountId: acc.id, kind: 'INCOME', amount: '5000', date: '2026-12-01' }); // Dec
    await tx({ accountId: acc.id, kind: 'EXPENSE', amount: '25', date: '2027-01-31' }); // Jan
    await tx({ cardId: san.id, kind: 'EXPENSE', amount: '200', date: '2026-12-07', description: 'Depois do fechamento' }); // Jan
    await tx({ cardId: san.id, kind: 'EXPENSE', amount: '50', date: '2026-12-05' }); // Dec
    await tx({ cardId: san.id, kind: 'INCOME', amount: '30', date: '2026-12-08' }); // refund, Jan
    await tx({ cardId: late.id, kind: 'EXPENSE', amount: '70', date: '2026-12-20' }); // Dec invoice, due 05/01 → Jan
    await tx({ cardId: late.id, kind: 'EXPENSE', amount: '40', date: '2026-11-10' }); // Nov invoice, due 05/12 → Dec
    await tx({ cardId: san.id, kind: 'EXPENSE', amount: '300', date: '2026-11-07', installments: 3 }); // Dec, Jan, Feb

    const expected: Record<string, [string, string]> = {
      '2026-11': ['100.00', '0.00'], '2026-12': ['190.00', '5000.00'], '2027-01': ['395.00', '30.00'], '2027-02': ['100.00', '0.00'],
    };
    for (const [m, [expense, income]] of Object.entries(expected)) {
      const s = await get(`/transactions/summary?month=${m}`);
      const b = await get(`/budget?month=${m}`);
      const r = await get(`/reports/monthly?month=${m}`);
      expect([m, s.expense, b.spent, r.expenses], m).toEqual([m, expense, expense, expense]);
      expect([m, s.income, r.income], m).toEqual([m, income, income]);
    }

    const jan = await get('/transactions?month=2027-01');
    expect(jan.map((t: { amount: string }) => t.amount).sort()).toEqual(['100.00', '200.00', '25.00', '30.00', '70.00']);
    expect(jan.find((t: { description: string }) => t.description === 'Depois do fechamento'))
      .toMatchObject({ date: '2026-12-07', invoiceMonth: '2027-01', bookingMonth: '2027-01' });
    expect((await get('/transactions?month=2026-12')).map((t: { amount: string }) => t.amount).sort()).toEqual(['100.00', '40.00', '50.00', '5000.00']);
  });
});
