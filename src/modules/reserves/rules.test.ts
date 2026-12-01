import { describe, it, expect } from 'vitest';
import { goesNegativeFrom, crossedMilestone } from './rules.js';

const D = (date: string, amount: string) => ({ date, kind: 'DEPOSIT' as const, amount });
const W = (date: string, amount: string) => ({ date, kind: 'WITHDRAW' as const, amount });

describe('goesNegativeFrom (running balance, day by day)', () => {
  it.each([
    ['withdrawal within the balance', [D('2026-12-01', '100'), W('2026-12-05', '100')], '2026-12-05', false],
    ['withdrawal above the balance', [D('2026-12-01', '100'), W('2026-12-05', '100.01')], '2026-12-05', true],
    ['past withdrawal before the deposit that would cover it', [D('2026-12-10', '500'), W('2026-12-05', '200')], '2026-12-05', true],
    ['past withdrawal breaks a later withdrawal', [D('2026-12-01', '500'), W('2026-12-10', '400'), W('2026-12-03', '200')], '2026-12-03', true],
    ['past withdrawal that fits all later days', [D('2026-12-01', '500'), W('2026-12-10', '200'), W('2026-12-03', '300')], '2026-12-03', false],
    ['same-day deposit covers the withdrawal', [W('2026-12-05', '50'), D('2026-12-05', '50')], '2026-12-05', false],
    ['deleting a deposit a later withdrawal needs', [W('2026-12-10', '300'), D('2026-12-01', '200')], '2026-12-01', true],
    ['an euro buy covers a withdrawal like a deposit', [{ date: '2026-12-01', kind: 'FX_BUY', amount: '100' }, W('2026-12-02', '100')], '2026-12-02', false],
    ['a negative day before `from` is not our problem', [W('2026-11-01', '10'), D('2026-12-01', '100')], '2026-12-01', false],
  ] as const)('%s', (_, moves, from, expected) => {
    expect(goesNegativeFrom(moves, from)).toBe(expected);
  });
});

describe('crossedMilestone (multiples of 10% of the goal target)', () => {
  it.each([
    ['no crossing', '1000', '2000', '70000', null],
    ['crosses 10%', '6000', '7500', '70000', 10],
    ['exactly hits 20%', '13999', '14000', '70000', 20],
    ['jumps two milestones: reports the highest', '6000', '21500', '70000', 30],
    ['already at 20% stays 20%', '14000', '15000', '70000', null],
    ['caps at 100%', '69000', '90000', '70000', 100],
    ['beyond 100% is no new milestone', '75000', '80000', '70000', null],
    ['zero target', '0', '10', '0', null],
  ] as const)('%s', (_, before, after, target, expected) => {
    expect(crossedMilestone(before, after, target)).toEqual(expected === null ? null : { pct: expected });
  });
});
