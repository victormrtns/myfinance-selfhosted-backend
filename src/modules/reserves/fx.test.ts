import { describe, it, expect } from 'vitest';
import { fxSummary, monthlyDepositStreak } from './fx.js';

const B = (eur: string, brl: string) => ({ kind: 'FX_BUY' as const, amount: eur, brlAmount: brl });
const D = (eur: string) => ({ kind: 'DEPOSIT' as const, amount: eur, brlAmount: null });
const W = (eur: string) => ({ kind: 'WITHDRAW' as const, amount: eur, brlAmount: null });

describe('fxSummary (weighted average cost, chronological moves)', () => {
  it.each([
    ['nothing bought', [], '6.00', { eurBalance: '0.00', brlPaid: '0.00', avgRate: null, valueBrl: '0.00', gainBrl: '0.00', gainPct: null }],
    ['one buy, rate went up', [B('1000', '6000')], '6.30', { eurBalance: '1000.00', brlPaid: '6000.00', avgRate: '6.000000', valueBrl: '6300.00', gainBrl: '300.00', gainPct: 0.05 }],
    ['one buy, rate went down', [B('1000', '6000')], '5.70', { valueBrl: '5700.00', gainBrl: '-300.00', gainPct: -0.05 }],
    ['two buys weight the average', [B('1000', '6000'), B('500', '3150')], '6.10', { eurBalance: '1500.00', brlPaid: '9150.00', avgRate: '6.100000', gainBrl: '0.00', gainPct: 0 }],
    ['withdrawal lowers brlPaid proportionally, keeps the average', [B('1000', '6000'), B('1000', '6400'), W('500')], '6.20',
      { eurBalance: '1500.00', brlPaid: '9300.00', avgRate: '6.200000', valueBrl: '9300.00', gainBrl: '0.00' }],
    ['withdrawing everything zeroes the cost', [B('100', '600'), W('100')], '6.00', { eurBalance: '0.00', brlPaid: '0.00', avgRate: null }],
    ['a plain EUR deposit enters at the running average', [B('1000', '6000'), D('500')], '6.00', { eurBalance: '1500.00', brlPaid: '9000.00', avgRate: '6.000000', gainBrl: '0.00' }],
    ['a deposit before any buy has no cost', [D('100'), B('100', '600')], '6.00', { eurBalance: '200.00', brlPaid: '600.00', avgRate: '3.000000', gainBrl: '600.00', gainPct: 1 }],
  ] as const)('%s', (_, moves, rate, expected) => {
    expect(fxSummary(moves, rate)).toMatchObject(expected);
  });

  it('without a quote today: value and gain are unknown', () => {
    expect(fxSummary([B('1000', '6000')], null)).toMatchObject({ eurBalance: '1000.00', brlPaid: '6000.00', avgRate: '6.000000', valueBrl: null, gainBrl: null, gainPct: null });
  });
});

describe('monthlyDepositStreak (months with ≥1 deposit or euro buy)', () => {
  it.each([
    ['no deposits', [], '2027-03-10', 0],
    ['this month only', ['2027-03-02'], '2027-03-10', 1],
    ['current month not yet: ends at the previous one', ['2027-01-05', '2027-02-20'], '2027-03-10', 2],
    ['a gap breaks it', ['2026-11-30', '2027-01-05', '2027-02-20', '2027-03-01'], '2027-03-10', 3],
    ['last month empty: streak is 0', ['2027-01-05'], '2027-03-10', 0],
  ] as const)('%s', (_, days, today, expected) => {
    expect(monthlyDepositStreak(days, today)).toBe(expected);
  });
});
