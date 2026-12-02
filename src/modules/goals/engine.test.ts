import { describe, it, expect } from 'vitest';
import {
  activeDeadline, customValue, evaluate, expectedToDate, goalStatus, monthSummary, monthlyPace, monthsLeft, progressPct,
  type GoalSpec,
} from './engine.js';

const SPAIN: GoalSpec = { kind: 'SPAIN_RESERVE', target: 70000, startValue: 0, startDate: '2026-12-01', deadline: '2027-06-30', deadlineMax: '2027-08-30' };
// 10-day goal: expected is exactly 50 on 2027-01-06, tolerance 5.
const TEN: GoalSpec = { kind: 'CUSTOM', target: 100, startValue: 0, startDate: '2027-01-01', deadline: '2027-01-11', deadlineMax: null };
// Weight over the same 10 days: expected 82 on 2027-01-06, tolerance 3.85.
const W10: GoalSpec = { kind: 'WEIGHT', target: 77, startValue: 87, startDate: '2027-01-01', deadline: '2027-01-11', deadlineMax: null };
const WEIGHT: GoalSpec = { kind: 'WEIGHT', target: 77, startValue: 84, startDate: '2026-12-01', deadline: '2027-05-31', deadlineMax: null };
const JIU: GoalSpec = { kind: 'TRAINING_JIU', target: 150, startValue: 0, startDate: '2027-01-01', deadline: '2027-12-31', deadlineMax: null };

describe('activeDeadline', () => {
  it.each([
    [SPAIN, '2027-06-30', '2027-06-30'],
    [SPAIN, '2027-07-01', '2027-08-30'],
    [TEN, '2027-03-01', '2027-01-11'],
  ])('%#: %s', (g, today, want) => expect(activeDeadline(g, today)).toBe(want));
});

describe('expectedToDate', () => {
  it.each([
    ['before the start', SPAIN, '2026-11-15', 0],
    ['on the start', SPAIN, '2026-12-01', 0],
    ['halfway', TEN, '2027-01-06', 50],
    ['on the ideal deadline', SPAIN, '2027-06-30', 70000],
    ['weight halfway goes down', W10, '2027-01-06', 82],
    ['after the deadline is capped', TEN, '2027-02-01', 100],
    ['after the limit is capped', SPAIN, '2027-09-10', 70000],
  ])('%s', (_name, g, today, want) => expect(expectedToDate(g, today)).toBeCloseTo(want, 6));

  it('past the ideal date it re-spreads over the limit date', () => {
    // 2026-12-01 → 2027-08-30 = 272 days; 2026-12-01 → 2027-07-15 = 226 days
    expect(expectedToDate(SPAIN, '2027-07-15')).toBeCloseTo((70000 * 226) / 272, 6);
  });
});

describe('goalStatus (±5% of target)', () => {
  it.each([
    [TEN, 55, 'AHEAD'],
    [TEN, 54.99, 'ON_TRACK'],
    [TEN, 50, 'ON_TRACK'],
    [TEN, 45, 'ON_TRACK'],
    [TEN, 44.99, 'BEHIND'],
    [W10, 78, 'AHEAD'],
    [W10, 82, 'ON_TRACK'],
    [W10, 86, 'BEHIND'],
  ] as const)('%#: current %s → %s', (g, current, want) => expect(goalStatus(g, current, '2027-01-06')).toBe(want));
});

describe('monthsLeft and monthlyPace (current month included)', () => {
  it.each([
    ['spain in december: Dec..Jun = 7', SPAIN, 8000, '2026-12-10', 7, 8857.142857],
    ['spain after the ideal date uses the limit: Jul..Aug = 2', SPAIN, 60000, '2027-07-10', 2, 5000],
    ['weight: Dec..May = 6', WEIGHT, 84, '2026-12-05', 6, 7 / 6],
    ['weight reached', WEIGHT, 76.5, '2027-04-01', 2, 0],
    ['jiu before 2027 counts from January', JIU, 0, '2026-12-15', 12, 12.5],
    ['past the deadline it is at least 1', JIU, 100, '2028-02-01', 1, 50],
  ] as const)('%s', (_name, g, current, today, months, pace) => {
    expect(monthsLeft(g, today)).toBe(months);
    expect(monthlyPace(g, current, today)).toBeCloseTo(pace, 4);
  });
});

describe('progressPct', () => {
  it.each([
    [SPAIN, 8000, 11.428571],
    [SPAIN, 90000, 100],
    [WEIGHT, 80, 57.142857],
    [WEIGHT, 86, 0],
    [{ ...TEN, startValue: 100 }, 100, 100],
  ] as const)('%#', (g, current, want) => expect(progressPct(g, current)).toBeCloseTo(want, 4));
});

describe('customValue', () => {
  it('SUM adds the entries to the start value', () => {
    expect(customValue('SUM', 2, [{ date: '2027-01-01', value: 3 }, { date: '2027-01-02', value: 4 }])).toBe(9);
  });
  it('LAST takes the latest entry by date', () => {
    expect(customValue('LAST', 90, [{ date: '2027-01-05', value: 70 }, { date: '2027-01-01', value: 72 }])).toBe(70);
  });
  it('LAST without entries is the start value', () => {
    expect(customValue('LAST', 90, [])).toBe(90);
  });
});

describe('evaluate and monthSummary', () => {
  it('evaluate rounds for display', () => {
    expect(evaluate(SPAIN, 8000, '2026-12-10')).toEqual({
      current: 8000, expected: 2985.78, status: 'AHEAD', progressPct: 11.4, monthlyPace: 8857.14, monthsLeft: 7, activeDeadline: '2027-06-30',
    });
  });
  it('counts AHEAD and ON_TRACK as on pace', () => {
    expect(monthSummary(['AHEAD', 'ON_TRACK', 'BEHIND'])).toEqual({ onPace: 2, total: 3 });
    expect(monthSummary([])).toEqual({ onPace: 0, total: 0 });
    expect(monthSummary(['ON_TRACK', 'NO_DATA', 'NO_DATA'])).toEqual({ onPace: 1, total: 1 });
  });
});
