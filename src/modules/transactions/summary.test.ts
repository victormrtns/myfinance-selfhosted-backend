import { describe, it, expect } from 'vitest';
import { monthSummary, positiveMonthsStreak } from './summary.js';

const food = { id: 'c1', name: 'Alimentação', color: '#111111' };
const home = { id: 'c2', name: 'Moradia', color: '#222222' };
const inc = (amount: string) => ({ kind: 'INCOME' as const, amount, category: null });
const exp = (amount: string, category: typeof food | null = food) => ({ kind: 'EXPENSE' as const, amount, category });
const res = (amount: string, reserveKind: 'DEPOSIT' | 'WITHDRAW') => ({ kind: 'RESERVE' as const, amount, reserveKind, category: null });

describe('monthSummary', () => {
  it.each([
    ['empty month', [], { income: '0.00', expense: '0.00', reserved: '0.00', net: '0.00', savingsRate: null }],
    ['RESERVE is not expense; savings rate over income', [inc('5000'), exp('1000'), res('1500', 'DEPOSIT'), res('250', 'WITHDRAW')],
      { income: '5000.00', expense: '1000.00', reserved: '1250.00', net: '2750.00', savingsRate: 0.25 }],
    ['no income: savingsRate is null', [exp('80'), res('100', 'DEPOSIT')], { income: '0.00', expense: '80.00', reserved: '100.00', net: '-180.00', savingsRate: null }],
    ['rate is rounded to 4 places', [inc('3000'), res('1000', 'DEPOSIT')], { income: '3000.00', expense: '0.00', reserved: '1000.00', net: '2000.00', savingsRate: 0.3333 }],
  ] as const)('%s', (_, txs, expected) => {
    expect(monthSummary(txs)).toMatchObject(expected);
  });

  it('groups expenses by category, biggest first, uncategorized included', () => {
    expect(monthSummary([exp('10', food), exp('300', home), exp('15.50', food), exp('5', null), inc('100')]).byCategory).toEqual([
      { categoryId: 'c2', name: 'Moradia', color: '#222222', total: '300.00' },
      { categoryId: 'c1', name: 'Alimentação', color: '#111111', total: '25.50' },
      { categoryId: null, name: 'Sem categoria', color: '#8A8A8A', total: '5.00' },
    ]);
  });
});

describe('positiveMonthsStreak', () => {
  const nets = (o: Record<string, number>) => new Map(Object.entries(o));
  it.each([
    ['no data', {}, '2026-12', '2026-12-15', 0],
    ['three positive past months', { '2026-09': 100, '2026-10': 50, '2026-11': 1 }, '2026-11', '2026-12-15', 3],
    ['a zero month breaks it', { '2026-09': 100, '2026-10': 0, '2026-11': 1 }, '2026-11', '2026-12-15', 1],
    ['a missing month breaks it', { '2026-08': 100, '2026-10': 10, '2026-11': 1 }, '2026-11', '2026-12-15', 2],
    ['current month in progress and not positive yet: counts from the previous', { '2026-10': 10, '2026-11': 1, '2026-12': -500 }, '2026-12', '2026-12-15', 2],
    ['current month already positive counts', { '2026-11': 1, '2026-12': 5 }, '2026-12', '2026-12-15', 2],
    ['a closed negative month ends at zero', { '2026-10': 10, '2026-11': -1 }, '2026-11', '2026-12-15', 0],
    ['crosses the year', { '2026-12': 10, '2027-01': 10 }, '2027-01', '2027-03-01', 2],
  ] as const)('%s', (_, o, month, today, expected) => {
    expect(positiveMonthsStreak(nets(o), month, today)).toBe(expected);
  });
});
