import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';

const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);

const h = authHeader();
const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, headers: h, payload });
const json = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) => (await call(method, url, payload)).json();
const account = (name = 'Nubank', initialBalance = '0') => json('POST', '/accounts', { name, initialBalance });
// Closes on the 10th, due on the 17th. Dates are in 2024 so every invoice is long past due.
const card = (extra: object = {}) => json('POST', '/cards', { name: 'Visa', closingDay: 10, dueDay: 17, ...extra });
const buy = (cardId: string, date: string, amount: string, extra: object = {}) =>
  call('POST', '/transactions', { cardId, kind: 'EXPENSE', amount, date, description: 'Compra', ...extra });
const pay = (cardId: string, month: string, fromAccountId: string, amount: string, date = `${month}-15`) =>
  call('POST', `/cards/${cardId}/invoices/${month}/payments`, { fromAccountId, amount, date });
const balances = async () => (await json('GET', '/accounts')).map((a: { balance: string }) => a.balance);

describe('cards CRUD', () => {
  it('creates, lists, updates and archives a card; it never shows up as an account', async () => {
    await account();
    const r = await call('POST', '/cards', { name: ' Visa ', closingDay: 10, dueDay: 17, limit: '5000', initialDebt: '1200.50' });
    expect(r.statusCode).toBe(201);
    const c = r.json();
    expect(c).toEqual({
      id: c.id, name: 'Visa', closingDay: 10, dueDay: 17, limit: '5000.00', initialDebt: '1200.50', archived: false,
      currentDebt: '1200.50', availableLimit: '3799.50',
    });
    expect((await card({ name: 'Sem limite' }))).toMatchObject({ limit: null, initialDebt: '0.00', currentDebt: '0.00', availableLimit: null });
    expect(await json('GET', '/cards')).toHaveLength(2);
    expect((await json('GET', '/accounts')).map((a: { name: string }) => a.name)).toEqual(['Nubank']);
    expect((await call('PATCH', `/accounts/${c.id}`, { name: 'x' })).statusCode).toBe(404);
    expect((await call('DELETE', `/accounts/${c.id}`)).statusCode).toBe(404);

    const p = await json('PATCH', `/cards/${c.id}`, { name: 'Visa Gold', closingDay: 31, limit: null, initialDebt: '0', archived: true });
    expect(p).toMatchObject({ name: 'Visa Gold', closingDay: 31, dueDay: 17, limit: null, initialDebt: '0.00', archived: true, currentDebt: '0.00' });
    expect((await json('GET', '/cards')).map((x: { name: string }) => x.name)).toEqual(['Sem limite', 'Visa Gold']); // archived last
  });

  it.each([
    [{ closingDay: 0 }], [{ closingDay: 32 }], [{ dueDay: 0 }], [{ dueDay: 1.5 }], [{ name: '' }], [{ limit: '0' }], [{ initialDebt: '-1' }],
  ])('rejects %j', async (bad) => {
    expect((await call('POST', '/cards', { name: 'Visa', closingDay: 10, dueDay: 17, ...bad })).statusCode).toBe(400);
  });

  it('deletes an unused card, refuses one with purchases, hides other users’ cards', async () => {
    const empty = await card();
    expect((await call('DELETE', `/cards/${empty.id}`)).statusCode).toBe(204);
    const used = await card();
    await buy(used.id, '2024-03-05', '10');
    const r = await call('DELETE', `/cards/${used.id}`);
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('CARD_HAS_TRANSACTIONS');
    expect((await call('PATCH', '/cards/00000000-0000-4000-8000-000000000000', { name: 'x' })).statusCode).toBe(404);
    const acc = await account();
    expect((await call('GET', `/cards/${acc.id}/invoices`)).statusCode).toBe(404); // an account is not a card
  });
});

describe('card purchases', () => {
  it('lands on the card, shows cardId/invoiceMonth and changes no account balance', async () => {
    await account('Nubank', '100');
    const c = await card();
    const food = (await json('GET', '/categories?kind=EXPENSE')).find((x: { name: string }) => x.name === 'Alimentação');
    const r = await buy(c.id, '2024-03-11', '42.90', { categoryId: food.id });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({
      id: r.json().id, accountId: null, accountName: null, cardId: c.id, cardName: 'Visa', invoiceMonth: '2024-04', bookingMonth: '2024-04',
      categoryId: food.id, categoryName: 'Alimentação', categoryColor: food.color,
      kind: 'EXPENSE', amount: '42.90', date: '2024-03-11', description: 'Compra', note: null, reserveMoveId: null, reserveKind: null, toAccountId: null, toAccountName: null,
      installmentGroupId: null, installmentNumber: null, installmentCount: null, recurrenceId: null,
    });
    expect(await balances()).toEqual(['100.00']);
    expect((await json('GET', '/cards'))[0].currentDebt).toBe('42.90');
    expect(await json('GET', `/transactions?cardId=${c.id}`)).toHaveLength(1);
    expect(await json('GET', '/transactions?month=2024-03')).toHaveLength(0); // bought after closing: listed in April, its invoice's month
    expect(await json('GET', '/transactions?month=2024-04')).toHaveLength(1);
  });

  it('a refund (INCOME on the card) lowers the debt', async () => {
    const c = await card();
    await buy(c.id, '2024-03-05', '100');
    const r = await call('POST', '/transactions', { cardId: c.id, kind: 'INCOME', amount: '30', date: '2024-03-06', description: 'Estorno' });
    expect(r.statusCode).toBe(201);
    expect((await json('GET', '/cards'))[0].currentDebt).toBe('70.00');
    expect((await json('GET', `/cards/${c.id}/invoices/2024-03`)).purchases).toBe('70.00');
  });

  it('validates the target: one of account/card, no reserve on a card, archived card 409', async () => {
    const acc = await account();
    const c = await card();
    const spain = (await json('GET', '/reserves'))[0];
    const base = { kind: 'EXPENSE', amount: '1', date: '2024-03-05', description: 'x' };
    expect((await call('POST', '/transactions', { ...base, accountId: acc.id, cardId: c.id })).statusCode).toBe(400);
    expect((await call('POST', '/transactions', base)).statusCode).toBe(400);
    expect((await call('POST', '/transactions', { ...base, accountId: c.id })).statusCode).toBe(404); // a card is not an account
    expect((await call('POST', '/transactions', { ...base, cardId: acc.id })).statusCode).toBe(404);
    expect((await call('POST', '/transactions', { cardId: c.id, kind: 'RESERVE', amount: '1', date: '2024-03-05', reserveId: spain.id, reserveKind: 'DEPOSIT' })).statusCode).toBe(400);
    expect((await call('POST', '/transactions', { accountId: c.id, kind: 'RESERVE', amount: '1', date: '2024-03-05', reserveId: spain.id, reserveKind: 'DEPOSIT' })).statusCode).toBe(404);
    expect((await call('POST', `/reserves/${spain.id}/moves`, { accountId: c.id, kind: 'DEPOSIT', amount: '1', date: '2024-03-05' })).statusCode).toBe(404);

    const old = (await buy(c.id, '2024-03-05', '10')).json();
    await call('PATCH', `/cards/${c.id}`, { archived: true });
    const r = await buy(c.id, '2024-03-05', '1');
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('CARD_ARCHIVED');
    // Old purchases of an archived card stay editable; moving something onto it is not.
    expect((await call('PATCH', `/transactions/${old.id}`, { amount: '12' })).statusCode).toBe(200);
    const onAccount = (await call('POST', '/transactions', { ...base, accountId: acc.id })).json();
    expect((await call('PATCH', `/transactions/${onAccount.id}`, { cardId: c.id })).statusCode).toBe(409);
  });

  it('PATCH moves an expense between account and card', async () => {
    const acc = await account('Nubank', '100');
    const c = await card();
    const t = (await call('POST', '/transactions', { accountId: acc.id, kind: 'EXPENSE', amount: '40', date: '2024-03-05', description: 'x' })).json();
    expect(await balances()).toEqual(['60.00']);
    const moved = await json('PATCH', `/transactions/${t.id}`, { cardId: c.id });
    expect(moved).toMatchObject({ accountId: null, cardId: c.id, cardName: 'Visa', invoiceMonth: '2024-03' });
    expect(await balances()).toEqual(['100.00']);
    expect((await json('GET', '/cards'))[0].currentDebt).toBe('40.00');
    expect(await json('PATCH', `/transactions/${t.id}`, { accountId: acc.id })).toMatchObject({ accountId: acc.id, cardId: null, invoiceMonth: null });
    expect(await balances()).toEqual(['60.00']);
    expect((await call('PATCH', `/transactions/${t.id}`, { accountId: acc.id, cardId: c.id })).statusCode).toBe(400);
  });
});

describe('invoices and payments', () => {
  it('lists invoices by cycle, with the purchase on the closing day in that cycle', async () => {
    const c = await card();
    await buy(c.id, '2024-03-10', '100'); // closing day → March
    await buy(c.id, '2024-03-11', '50'); // → April
    const list = await json('GET', `/cards/${c.id}/invoices?from=2024-03&to=2024-04`);
    expect(list).toEqual([
      {
        month: '2024-03', periodStart: '2024-02-11', periodEnd: '2024-03-10', closingDate: '2024-03-10', dueDate: '2024-03-17',
        previousBalance: '0.00', purchases: '100.00', total: '100.00', payments: '0.00', amountDue: '100.00', status: 'OVERDUE',
      },
      {
        month: '2024-04', periodStart: '2024-03-11', periodEnd: '2024-04-10', closingDate: '2024-04-10', dueDate: '2024-04-17',
        previousBalance: '100.00', purchases: '50.00', total: '150.00', payments: '0.00', amountDue: '150.00', status: 'OVERDUE',
      },
    ]);
    // Default range: first invoice → the current one.
    const all = await json('GET', `/cards/${c.id}/invoices`);
    expect(all[0].month).toBe('2024-03');
    expect(all.at(-1).amountDue).toBe('150.00');
    expect((await call('GET', `/cards/${c.id}/invoices?from=2024-04&to=2024-03`)).statusCode).toBe(400);
    expect((await call('GET', `/cards/${c.id}/invoices/1900-01`)).statusCode).toBe(400);
  });

  it('closing day 31: February closes on its last day', async () => {
    const c = await card({ closingDay: 31, dueDay: 10 });
    await buy(c.id, '2023-02-28', '10');
    await buy(c.id, '2023-03-01', '20');
    const [feb, mar] = await json('GET', `/cards/${c.id}/invoices?from=2023-02&to=2023-03`);
    expect([feb.closingDate, feb.dueDate, feb.purchases]).toEqual(['2023-02-28', '2023-03-10', '10.00']);
    expect([mar.periodStart, mar.closingDate, mar.purchases]).toEqual(['2023-03-01', '2023-03-31', '20.00']);
  });

  it('partial payment: leaves the account, lowers the debt, carries the rest to the next invoice', async () => {
    const acc = await account('Nubank', '2000');
    const c = await card({ initialDebt: '200' });
    await buy(c.id, '2024-03-05', '800');
    await buy(c.id, '2024-03-20', '300');

    const r = await pay(c.id, '2024-03', acc.id, '400');
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({
      id: r.json().id, accountId: acc.id, accountName: 'Nubank', cardId: c.id, cardName: 'Visa', invoiceMonth: '2024-03', bookingMonth: '2024-03',
      categoryId: null, categoryName: null, categoryColor: null,
      kind: 'CARD_PAYMENT', amount: '400.00', date: '2024-03-15', description: 'Fatura Visa', note: null, reserveMoveId: null, reserveKind: null, toAccountId: null, toAccountName: null,
      installmentGroupId: null, installmentNumber: null, installmentCount: null, recurrenceId: null,
    });
    expect(await balances()).toEqual(['1600.00']);
    expect((await json('GET', '/cards'))[0].currentDebt).toBe('900.00');

    const mar = await json('GET', `/cards/${c.id}/invoices/2024-03`);
    expect(mar).toMatchObject({
      cardId: c.id, cardName: 'Visa', previousBalance: '200.00', purchases: '800.00', total: '1000.00', payments: '400.00', amountDue: '600.00', status: 'OVERDUE',
    });
    expect(mar.items.map((t: { kind: string; amount: string }) => [t.kind, t.amount])).toEqual([['CARD_PAYMENT', '400.00'], ['EXPENSE', '800.00']]);
    const apr = await json('GET', `/cards/${c.id}/invoices/2024-04`);
    expect(apr).toMatchObject({ previousBalance: '600.00', purchases: '300.00', total: '900.00', payments: '0.00', amountDue: '900.00' });

    // In Movimentações as its own kind, filterable.
    const list = await json('GET', '/transactions?kind=CARD_PAYMENT');
    expect(list).toHaveLength(1);
    expect(await json('GET', `/transactions?accountId=${acc.id}`)).toHaveLength(1);
    expect(await json('GET', `/transactions?cardId=${c.id}`)).toHaveLength(3);

    // Paying April in full settles March's remainder too.
    expect((await pay(c.id, '2024-04', acc.id, '900')).statusCode).toBe(201);
    const [m, a] = await json('GET', `/cards/${c.id}/invoices?from=2024-03&to=2024-04`);
    expect([m.status, m.amountDue, a.status, a.amountDue, a.previousBalance]).toEqual(['PAID', '0.00', 'PAID', '0.00', '600.00']);
    expect(await balances()).toEqual(['700.00']);
    expect((await json('GET', '/cards'))[0].currentDebt).toBe('0.00');
  });

  it('rejects paying an invoice later than the open one (422)', async () => {
    const acc = await account();
    const c = await card();
    const r = await pay(c.id, '2040-01', acc.id, '10');
    expect([r.statusCode, r.json().error.code, r.json().error.message]).toEqual([422, 'INVOICE_IN_FUTURE', 'Essa fatura ainda não existe.']);
  });

  it('rejects paying more than the invoice owes (422) and bad input', async () => {
    const acc = await account();
    const c = await card();
    await buy(c.id, '2024-03-05', '100');
    const over = await pay(c.id, '2024-03', acc.id, '100.01');
    expect(over.statusCode).toBe(422);
    expect(over.json().error.code).toBe('PAYMENT_EXCEEDS_DUE');
    expect((await pay(c.id, '2024-02', acc.id, '1')).statusCode).toBe(422); // nothing owed on that invoice
    expect((await pay(c.id, '2024-03', acc.id, '60')).statusCode).toBe(201);
    expect((await pay(c.id, '2024-03', acc.id, '40.01')).statusCode).toBe(422);
    // March's remainder was carried: paying it again through April must not exceed the debt.
    expect((await pay(c.id, '2024-04', acc.id, '40')).statusCode).toBe(201);
    expect((await pay(c.id, '2024-03', acc.id, '0.01')).statusCode).toBe(422);
    expect((await pay(c.id, '2024-03', acc.id, '0')).statusCode).toBe(400);
    expect((await pay(c.id, '2024-03', c.id, '1')).statusCode).toBe(404); // a card can't pay a card
    expect((await pay(acc.id, '2024-03', acc.id, '1')).statusCode).toBe(404);
    await call('PATCH', `/accounts/${acc.id}`, { archived: true });
    expect((await pay(c.id, '2024-03', acc.id, '1')).json().error.code).toBe('ACCOUNT_ARCHIVED');
  });

  it('undo = delete the payment: account and card go back together; payments are not editable', async () => {
    const acc = await account('Nubank', '500');
    const c = await card();
    await buy(c.id, '2024-03-05', '100');
    const p = (await pay(c.id, '2024-03', acc.id, '100')).json();
    expect((await json('GET', `/cards/${c.id}/invoices/2024-03`)).status).toBe('PAID');
    const edit = await call('PATCH', `/transactions/${p.id}`, { amount: '1' });
    expect(edit.statusCode).toBe(409);
    expect(edit.json().error.code).toBe('EDIT_CARD_PAYMENT');
    expect((await call('DELETE', `/accounts/${acc.id}`)).statusCode).toBe(409); // the payment is one of its entries

    expect((await call('DELETE', `/transactions/${p.id}`)).statusCode).toBe(204);
    expect(await balances()).toEqual(['500.00']);
    expect((await json('GET', '/cards'))[0].currentDebt).toBe('100.00');
    expect(await json('GET', `/cards/${c.id}/invoices/2024-03`)).toMatchObject({ payments: '0.00', amountDue: '100.00', status: 'OVERDUE' });
  });

  it('an archived card can still be paid', async () => {
    const acc = await account();
    const c = await card({ initialDebt: '50' });
    await call('PATCH', `/cards/${c.id}`, { archived: true });
    const month = (await json('GET', `/cards/${c.id}/invoices`))[0].month;
    expect((await pay(c.id, month, acc.id, '50')).statusCode).toBe(201);
  });
});

describe('debts', () => {
  it.each([
    // [initial debt, purchases, payment on 2024-03, current debt]
    ['0', [], null, '0.00'],
    ['500', [], null, '500.00'],
    ['500', ['100.10', '0.90'], null, '601.00'],
    ['500', ['100'], '250', '350.00'],
    ['0', ['100'], '100', '0.00'],
  ])('initial %s + purchases %j − payment %s = %s', async (initialDebt, purchases, payment, debt) => {
    const acc = await account();
    const c = await card({ initialDebt });
    for (const amount of purchases) await buy(c.id, '2024-03-05', amount);
    // The initial debt enters on the card's first invoice; with 2024 purchases that is 2024-03.
    if (payment) expect((await pay(c.id, purchases.length ? '2024-03' : (await json('GET', `/cards/${c.id}/invoices`))[0].month, acc.id, payment)).statusCode).toBe(201);
    const d = await json('GET', '/debts');
    expect(d.total).toBe(debt);
    expect(d.cards).toHaveLength(1);
    expect(d.cards[0]).toMatchObject({ cardId: c.id, name: 'Visa', initialDebt: `${Number(initialDebt).toFixed(2)}`, currentDebt: debt });
    expect(d.cards[0].nextDue).toEqual(debt === '0.00' ? null : { date: expect.stringMatching(/^\d{4}-\d{2}-17$/), amount: debt });
  });

  it('sums every card; an archived card only counts while it owes', async () => {
    expect(await json('GET', '/debts')).toEqual({ total: '0.00', cards: [] });
    const a = await card({ name: 'A', initialDebt: '100' });
    const b = await card({ name: 'B', initialDebt: '50.50' });
    const paid = await card({ name: 'C' });
    await buy(a.id, '2024-03-05', '10');
    await call('PATCH', `/cards/${b.id}`, { archived: true });
    await call('PATCH', `/cards/${paid.id}`, { archived: true });
    const d = await json('GET', '/debts');
    expect(d.total).toBe('160.50');
    expect(d.cards.map((x: { name: string; currentDebt: string }) => [x.name, x.currentDebt])).toEqual([['A', '110.00'], ['B', '50.50']]);
  });
});

describe('summary with cards', () => {
  it('counts the purchase as expense in its month and the invoice payment nowhere', async () => {
    const acc = await account();
    const c = await card();
    const food = (await json('GET', '/categories?kind=EXPENSE')).find((x: { name: string }) => x.name === 'Alimentação');
    await call('POST', '/transactions', { accountId: acc.id, kind: 'INCOME', amount: '5000', date: '2024-03-01', description: 'Salário' });
    await call('POST', '/transactions', { accountId: acc.id, kind: 'INCOME', amount: '5000', date: '2024-04-01', description: 'Salário' });
    await buy(c.id, '2024-03-05', '300', { categoryId: food.id });
    await call('POST', '/transactions', { accountId: acc.id, kind: 'EXPENSE', amount: '100', date: '2024-03-06', description: 'Pix' });
    expect((await pay(c.id, '2024-03', acc.id, '300', '2024-04-15')).statusCode).toBe(201);

    expect(await json('GET', '/transactions/summary?month=2024-03')).toMatchObject({
      income: '5000.00', expense: '400.00', reserved: '0.00', net: '4600.00',
      byCategory: [{ categoryId: food.id, total: '300.00' }, { categoryId: null, total: '100.00' }],
    });
    // April: the payment left the account but is not a second expense.
    expect(await json('GET', '/transactions/summary?month=2024-04')).toMatchObject({
      income: '5000.00', expense: '0.00', reserved: '0.00', net: '5000.00', byCategory: [], positiveMonthsStreak: 2,
    });
    expect(await json('GET', '/transactions?month=2024-04&kind=CARD_PAYMENT')).toHaveLength(1);
    expect(await balances()).toEqual(['9600.00']);
  });
});
