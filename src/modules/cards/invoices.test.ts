import { describe, it, expect } from 'vitest';
import { buildInvoices, cardDebt, closingDate, cycleOf, dueDate, invoiceStatus, nextDue, type CardEntry } from './invoices.js';

const buy = (date: string, amount: string): CardEntry => ({ kind: 'EXPENSE', date, amount });
const refund = (date: string, amount: string): CardEntry => ({ kind: 'INCOME', date, amount });
const pay = (invoiceMonth: string, amount: string, date = `${invoiceMonth}-15`): CardEntry => ({ kind: 'CARD_PAYMENT', date, amount, invoiceMonth });

describe('cycleOf', () => {
  it.each([
    // [closing day, purchase date, invoice month]
    [10, '2026-12-09', '2026-12'],
    [10, '2026-12-10', '2026-12'], // on the closing day → this cycle
    [10, '2026-12-11', '2027-01'], // after → next, across the year
    [31, '2027-01-31', '2027-01'],
    [31, '2027-02-28', '2027-02'], // 31 clamps to Feb 28: the 28th is the closing day
    [31, '2027-03-01', '2027-03'],
    [30, '2027-02-28', '2027-02'],
    [28, '2028-02-29', '2028-03'], // leap year: the 29th is after a closing day 28
    [31, '2028-02-29', '2028-02'], // leap year clamp → 29
    [31, '2027-04-30', '2027-04'], // 30-day month
    [1, '2026-12-01', '2026-12'],
    [1, '2026-12-02', '2027-01'],
  ])('closing %i, bought %s → %s', (closingDay, date, month) => {
    expect(cycleOf(date, { closingDay, dueDay: 5 })).toBe(month);
  });
});

describe('closingDate / dueDate', () => {
  it.each([
    // [closing, due, month, closing date, due date]
    [10, 17, '2026-12', '2026-12-10', '2026-12-17'], // due after closing → same month
    [25, 5, '2026-12', '2026-12-25', '2027-01-05'], // due before closing → next month
    [10, 10, '2026-12', '2026-12-10', '2027-01-10'], // same day → next month
    [31, 10, '2027-02', '2027-02-28', '2027-03-10'],
    [20, 31, '2027-02', '2027-02-20', '2027-02-28'], // due day clamps too
    [25, 31, '2027-01', '2027-01-25', '2027-01-31'],
    [31, 30, '2027-01', '2027-01-31', '2027-02-28'],
  ])('closing %i due %i in %s', (closingDay, dueDay, m, closes, due) => {
    expect(closingDate(m, { closingDay, dueDay })).toBe(closes);
    expect(dueDate(m, { closingDay, dueDay })).toBe(due);
  });
});

describe('invoiceStatus', () => {
  const inv = { closingDate: '2026-12-10', dueDate: '2026-12-17' };
  it.each([
    // [charged, payments, amountDue, today, status]
    ['0', '0', '0', '2026-12-05', 'OPEN'], // nothing yet
    ['100', '0', '100', '2026-12-10', 'OPEN'], // closing day itself is still open
    ['100', '0', '100', '2026-12-11', 'CLOSED'],
    ['100', '0', '100', '2026-12-17', 'CLOSED'], // due day itself is not late
    ['100', '0', '100', '2026-12-18', 'OVERDUE'],
    ['100', '40', '60', '2026-12-05', 'PARTIAL'], // paid part before closing
    ['100', '40', '60', '2026-12-12', 'PARTIAL'],
    ['100', '40', '60', '2026-12-18', 'OVERDUE'], // partial and late
    ['100', '100', '0', '2026-12-05', 'PAID'], // paid in advance
    ['100', '100', '0', '2026-12-12', 'PAID'],
    ['100', '100', '0', '2027-03-01', 'PAID'],
    ['100', '40', '0', '2027-03-01', 'PAID'], // the rest was settled on a later invoice
    ['0', '0', '0', '2026-12-12', 'PAID'], // closed with nothing to pay
    ['-30', '0', '0', '2026-12-05', 'OPEN'], // only a credit so far
  ])('charged %s paid %s due %s on %s → %s', (charged, payments, amountDue, today, status) => {
    expect(invoiceStatus({ ...inv, charged, payments, amountDue }, today)).toBe(status);
  });
});

describe('buildInvoices', () => {
  const card = { closingDay: 10, dueDay: 17, initialDebt: '0', firstMonth: '2026-12' };
  const build = (entries: CardEntry[], today: string, c = card, from = '2026-12', to = '2027-02') => buildInvoices(c, entries, { from, to }, today);

  it('describes one invoice', () => {
    const [dec] = build([buy('2026-11-11', '100'), buy('2026-12-10', '50.50'), refund('2026-12-01', '20'), buy('2026-12-11', '999')], '2026-12-05');
    expect(dec).toEqual({
      month: '2026-12', periodStart: '2026-11-11', periodEnd: '2026-12-10', closingDate: '2026-12-10', dueDate: '2026-12-17',
      previousBalance: '0.00', purchases: '130.50', total: '130.50', payments: '0.00', amountDue: '130.50', status: 'OPEN',
    });
  });

  it.each([
    // [paid on Dec, paid on Jan, today] → [dec status, dec due, jan previous, jan due, jan status]
    ['0', '0', '2026-12-12', 'CLOSED', '1000.00', '1000.00', '1200.00', 'OPEN'],
    ['400', '0', '2026-12-12', 'PARTIAL', '600.00', '600.00', '800.00', 'OPEN'],
    ['400', '0', '2026-12-20', 'OVERDUE', '600.00', '600.00', '800.00', 'OPEN'],
    ['400', '0', '2027-01-12', 'OVERDUE', '600.00', '600.00', '800.00', 'CLOSED'],
    ['400', '800', '2027-01-12', 'PAID', '0.00', '600.00', '0.00', 'PAID'], // paying January in full settles December's remainder
    ['400', '300', '2027-01-12', 'OVERDUE', '300.00', '600.00', '500.00', 'PARTIAL'], // later payments pay the oldest debt first
    ['1000', '0', '2026-12-12', 'PAID', '0.00', '0.00', '200.00', 'OPEN'],
    ['0', '1200', '2027-01-20', 'PAID', '0.00', '1000.00', '0.00', 'PAID'], // never paid December itself
    ['0', '0', '2027-01-20', 'OVERDUE', '1000.00', '1000.00', '1200.00', 'OVERDUE'],
  ])('carry over: Dec paid %s, Jan paid %s, on %s', (decPaid, janPaid, today, decStatus, decDue, janPrev, janDue, janStatus) => {
    const entries = [buy('2026-12-01', '1000'), buy('2026-12-20', '200')];
    if (decPaid !== '0') entries.push(pay('2026-12', decPaid));
    if (janPaid !== '0') entries.push(pay('2027-01', janPaid));
    const [dec, jan, feb] = build(entries, today);
    expect([dec.status, dec.amountDue, jan.previousBalance, jan.amountDue, jan.status]).toEqual([decStatus, decDue, janPrev, janDue, janStatus]);
    expect(feb.previousBalance).toBe(jan.amountDue); // and so on down the chain
    expect(feb.amountDue).toBe(cardDebt('0', entries).toFixed(2)); // the last invoice always carries the whole debt
  });

  it('puts the initial debt on the first invoice as carried balance', () => {
    const c = { ...card, initialDebt: '500' };
    const [dec, jan] = build([buy('2026-12-02', '100'), pay('2026-12', '150')], '2026-12-12', c);
    expect([dec.previousBalance, dec.purchases, dec.total, dec.payments, dec.amountDue, dec.status]).toEqual(['500.00', '100.00', '600.00', '150.00', '450.00', 'PARTIAL']);
    expect(jan.previousBalance).toBe('450.00');
  });

  it('starts at the earliest entry and returns empty invoices before it', () => {
    const c = { ...card, initialDebt: '500' };
    const [oct, nov, dec] = build([buy('2026-11-05', '10')], '2026-12-12', c, '2026-10', '2026-12');
    expect([oct.previousBalance, oct.amountDue, oct.status]).toEqual(['0.00', '0.00', 'PAID']);
    expect([nov.previousBalance, nov.amountDue]).toEqual(['500.00', '510.00']);
    expect(dec.previousBalance).toBe('510.00');
  });

  it('a refund larger than the purchases carries a credit forward', () => {
    const [dec, jan] = build([buy('2026-12-01', '50'), refund('2026-12-02', '80'), buy('2026-12-20', '100')], '2026-12-12');
    expect([dec.purchases, dec.amountDue, dec.status]).toEqual(['-30.00', '0.00', 'PAID']);
    expect([jan.previousBalance, jan.amountDue]).toEqual(['-30.00', '70.00']);
  });

  it('closing day 31: all of February stays in February', () => {
    const c = { ...card, closingDay: 31, dueDay: 10, firstMonth: '2027-01' };
    const [jan, feb, mar] = buildInvoices(c, [buy('2027-01-31', '1'), buy('2027-02-01', '2'), buy('2027-02-28', '4'), buy('2027-03-01', '8')], { from: '2027-01', to: '2027-03' }, '2027-03-05');
    expect([jan.purchases, feb.purchases, mar.purchases]).toEqual(['1.00', '6.00', '8.00']);
    expect([feb.periodStart, feb.periodEnd, feb.dueDate]).toEqual(['2027-02-01', '2027-02-28', '2027-03-10']);
  });
});

describe('cardDebt / nextDue', () => {
  it.each([
    ['0', [], '0.00'],
    ['500', [], '500.00'],
    ['500', [buy('2026-12-01', '100.10'), buy('2026-12-20', '0.90')], '601.00'],
    ['500', [buy('2026-12-01', '100'), pay('2026-12', '250')], '350.00'],
    ['0', [buy('2026-12-01', '100'), refund('2026-12-02', '30'), pay('2026-12', '70')], '0.00'],
    ['0', [refund('2026-12-02', '30')], '-30.00'],
  ])('initial %s → %s', (initial, entries, debt) => {
    expect(cardDebt(initial, entries as CardEntry[]).toFixed(2)).toBe(debt);
  });

  it.each([
    [[], '2026-12-12', null],
    [[['2026-12-17', '0.00'], ['2027-01-17', '0.00']], '2026-12-12', null],
    [[['2026-12-17', '600.00'], ['2027-01-17', '800.00']], '2026-12-12', { date: '2026-12-17', amount: '600.00' }],
    [[['2026-12-17', '600.00'], ['2027-01-17', '800.00']], '2026-12-20', { date: '2027-01-17', amount: '800.00' }], // December is late: January carries it
    [[['2026-12-17', '600.00'], ['2027-01-17', '600.00']], '2027-03-01', { date: '2027-01-17', amount: '600.00' }], // everything late → the latest
    [[['2026-12-17', '0.00'], ['2027-01-17', '200.00']], '2026-12-12', { date: '2027-01-17', amount: '200.00' }],
  ])('nextDue %#', (rows, today, expected) => {
    expect(nextDue((rows as string[][]).map(([dueDate, amountDue]) => ({ dueDate, amountDue })), today as string)).toEqual(expected);
  });
});
