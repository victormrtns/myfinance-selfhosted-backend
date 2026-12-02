import { describe, it, expect } from 'vitest';
import { contributionSummary, monthlyParts, status, type ContribBtc, type ContribMove, type Parts } from './contributions.js';

const mv = (id: string, date: string, kind: ContribMove['kind'], amount: string, o: Partial<ContribMove> = {}): ContribMove =>
  ({ id, date, kind, currency: kind === 'FX_BUY' ? 'EUR' : 'BRL', amount, brlAmount: null, pairedMoveId: null, ...o });
const bt = (date: string, sats: number, brlPaid: string | null, price: string | null = null): ContribBtc => ({ date, sats, brlPaid, price });
const flat = (p: Map<string, Parts>) => Object.fromEntries([...p].map(([m, x]) => [m, [x.reserveBrl.toFixed(2), x.eurBrl.toFixed(2), x.btcBrl.toFixed(2)]]));

describe('monthlyParts', () => {
  it.each<[string, ContribMove[], ContribBtc[], Record<string, string[]>, boolean]>([
    ['deposits minus withdrawals', [mv('a', '2027-01-03', 'DEPOSIT', '1000'), mv('b', '2027-01-20', 'WITHDRAW', '150.50')], [], { '2027-01': ['849.50', '0.00', '0.00'] }, false],
    ['external euro buy counts its R$', [mv('a', '2027-01-05', 'FX_BUY', '100', { brlAmount: '620' })], [], { '2027-01': ['0.00', '620.00', '0.00'] }, false],
    ['euro buy from the BRL reserve: pair ignored, no double count',
      [mv('d', '2027-01-02', 'DEPOSIT', '2000'), mv('w', '2027-01-05', 'WITHDRAW', '620'), mv('f', '2027-01-05', 'FX_BUY', '100', { brlAmount: '620', pairedMoveId: 'w' })],
      [], { '2027-01': ['2000.00', '0.00', '0.00'] }, false],
    ['pair listed FX first works too',
      [mv('f', '2027-01-05', 'FX_BUY', '100', { brlAmount: '620', pairedMoveId: 'w' }), mv('w', '2027-01-05', 'WITHDRAW', '620')], [], {}, false],
    ['EUR deposits/withdrawals (euros) do not count', [mv('e', '2027-01-05', 'DEPOSIT', '50', { currency: 'EUR' })], [], {}, false],
    ['BTC buy with brlPaid', [], [bt('2027-02-01', 100_000, '612.34', '999999')], { '2027-02': ['0.00', '0.00', '612.34'] }, false],
    ['BTC buy without brlPaid uses the day price', [], [bt('2027-02-01', 100_000, null, '600000')], { '2027-02': ['0.00', '0.00', '600.00'] }, false],
    ['BTC sell is negative at the day price (brlPaid ignored)', [], [bt('2027-02-01', 200_000, '1200'), bt('2027-02-10', -50_000, '1', '700000')], { '2027-02': ['0.00', '0.00', '850.00'] }, false],
    ['BTC without any price is left out and flagged', [], [bt('2027-02-01', 100_000, null, null)], {}, true],
    ['split by month', [mv('a', '2027-01-31', 'DEPOSIT', '10'), mv('b', '2027-02-01', 'DEPOSIT', '20')], [], { '2027-01': ['10.00', '0.00', '0.00'], '2027-02': ['20.00', '0.00', '0.00'] }, false],
  ])('%s', (_n, moves, btc, expected, missing) => {
    const r = monthlyParts(moves, btc);
    expect(flat(r.parts)).toEqual(expected);
    expect(r.missingPrice).toBe(missing);
  });
});

describe('status (AT = ±2% of the minimum)', () => {
  it.each([['980', 'AT'], ['1020', 'AT'], ['979.99', 'BELOW'], ['1020.01', 'ABOVE'], ['0', 'BELOW']])('%s vs 1000 → %s', (t, s) => expect(status(t, '1000')).toBe(s));
  it('min 0: anything ≥ 0 is AT or above', () => { expect(status('0', '0')).toBe('AT'); expect(status('5', '0')).toBe('ABOVE'); });
});

const totals = (o: Record<string, number>) =>
  monthlyParts(Object.entries(o).map(([m, v], i) => mv(String(i), `${m}-10`, v >= 0 ? 'DEPOSIT' : 'WITHDRAW', String(Math.abs(v)))), []).parts;
const run = (o: Record<string, number>, month: string, today: string, extra: { min?: string; income?: string } = {}) =>
  contributionSummary({ parts: totals(o), month, today, min: extra.min ?? '1000', minIsSuggested: false, income: extra.income ?? '0' });

describe('contributionSummary comparisons', () => {
  const hist = { '2027-01': 900, '2027-02': 1200, '2027-03': 1500, '2027-04': 1000 };
  it('vs min, previous month, average of the 3 before, % of income', () => {
    expect(run(hist, '2027-04', '2027-04-15', { income: '8000' }).current).toEqual({
      month: '2027-04', total: '1000.00', vsMin: '0.00', vsPrevMonth: '-500.00', vsAvg3: '-200.00', incomePct: 12.5, status: 'AT',
    });
  });
  it('first month with data: no previous month or average, no income', () => {
    expect(run({ '2027-01': 500 }, '2027-01', '2027-01-10').current).toMatchObject({ vsPrevMonth: null, vsAvg3: null, incomePct: null, status: 'BELOW', vsMin: '-500.00' });
  });
  it('average of 3 uses only months since the first data', () => {
    expect(run({ '2027-01': 600, '2027-02': 1000 }, '2027-02', '2027-02-10').current.vsAvg3).toBe('400.00');
  });
  it('12 months ending at the month, with parts; avg12 counts months since the first data', () => {
    const r = run(hist, '2027-04', '2027-04-15');
    expect(r.months.map((m) => m.month)).toEqual(['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03', '2027-04']);
    expect(r.months.at(-1)).toEqual({ month: '2027-04', total: '1000.00', reserveBrl: '1000.00', eurBrl: '0.00', btcBrl: '0.00' });
    expect(r.months[0].total).toBe('0.00');
    expect(r.avg12).toBe('1150.00');
    expect(r.recordMonth).toEqual({ month: '2027-03', total: '1500.00' });
  });
  it('later months are ignored', () => {
    expect(run({ '2027-01': 100, '2027-02': 5000 }, '2027-01', '2027-02-10').recordMonth).toEqual({ month: '2027-01', total: '100.00' });
  });
});

describe('streak at the minimum', () => {
  it.each<[string, Record<string, number>, string, string, number, number]>([
    ['current month not there yet → ends last month', { '2027-01': 1000, '2027-02': 1100, '2027-03': 200 }, '2027-03', '2027-03-10', 2, 2],
    ['current month reached counts', { '2027-01': 1000, '2027-02': 1100, '2027-03': 1000 }, '2027-03', '2027-03-10', 3, 3],
    ['a gap breaks it, best remembers', { '2027-01': 1000, '2027-02': 1000, '2027-03': 10, '2027-04': 1000 }, '2027-04', '2027-04-30', 1, 2],
    ['empty month breaks it', { '2027-01': 1000, '2027-03': 1000 }, '2027-03', '2027-03-01', 1, 1],
    ['closed past month below → 0', { '2027-01': 1000, '2027-02': 10 }, '2027-02', '2027-05-01', 0, 1],
    ['last month missed → 0', { '2027-01': 1000, '2027-02': 10 }, '2027-03', '2027-03-05', 0, 1],
    ['no data', {}, '2027-03', '2027-03-05', 0, 0],
  ])('%s', (_n, o, month, today, streak, best) => {
    expect(run(o, month, today)).toMatchObject({ streakAtMin: streak, bestStreakAtMin: best });
  });
  it('min 0 does not loop forever: bounded by the first month with data', () => {
    expect(run({ '2027-02': 0.01 }, '2027-03', '2027-03-05', { min: '0' }).streakAtMin).toBe(2);
  });
});
