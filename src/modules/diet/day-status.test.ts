import { describe, it, expect } from 'vitest';
import { dayQualifies, dayStatus, streakOf, monthPct, type DayFacts } from './day-status.js';

const d = (date: string, mealsLogged: number, kcal: number, kcalTarget: number | null = 2000): DayFacts =>
  ({ date, mealsLogged, kcal, kcalTarget });

describe('dayQualifies', () => {
  it.each([
    ['no meals', d('2026-12-01', 0, 0), false],
    ['one meal only', d('2026-12-01', 1, 900), false],
    ['two meals, under target', d('2026-12-01', 2, 1800), true],
    ['exactly target + 5%', d('2026-12-01', 3, 2100), true],
    ['above margin', d('2026-12-01', 3, 2100.5), false],
    ['no target yet', d('2026-12-01', 3, 1500, null), false],
  ])('%s', (_name, facts, expected) => {
    expect(dayQualifies(facts, 5)).toBe(expected);
  });

  it('respects a custom margin', () => {
    expect(dayQualifies(d('2026-12-01', 2, 2190), 10)).toBe(true);
  });
});

describe('dayStatus', () => {
  it('today is in progress, future is future', () => {
    expect(dayStatus(d('2026-12-05', 3, 9999), '2026-12-05', 5)).toBe('IN_PROGRESS');
    expect(dayStatus(d('2026-12-06', 0, 0), '2026-12-05', 5)).toBe('FUTURE');
  });
  it('past days', () => {
    expect(dayStatus(d('2026-12-04', 2, 1500), '2026-12-05', 5)).toBe('IN');
    expect(dayStatus(d('2026-12-04', 1, 1500), '2026-12-05', 5)).toBe('OUT');
    expect(dayStatus(d('2026-12-04', 2, 1500, null), '2026-12-05', 5)).toBe('NO_TARGET');
  });
});

describe('streakOf', () => {
  const run = [
    d('2026-12-01', 2, 1900), d('2026-12-02', 2, 1900), d('2026-12-03', 2, 1900), // 3 in
    d('2026-12-04', 2, 2500),                                                    // out
    d('2026-12-05', 2, 1900), d('2026-12-06', 3, 1950),                          // 2 in
  ];

  it('counts back from yesterday while today is still in progress and not qualifying', () => {
    expect(streakOf([...run, d('2026-12-07', 1, 500)], '2026-12-07', 5)).toEqual({ current: 2, record: 3 });
  });
  it('includes today when today already qualifies', () => {
    expect(streakOf([...run, d('2026-12-07', 2, 1500)], '2026-12-07', 5)).toEqual({ current: 3, record: 3 });
  });
  it('record grows with the current run', () => {
    const long = [...run, d('2026-12-07', 2, 1500), d('2026-12-08', 2, 1500)];
    expect(streakOf(long, '2026-12-08', 5)).toEqual({ current: 4, record: 4 });
  });
  it('a missed yesterday breaks the streak', () => {
    expect(streakOf([...run, d('2026-12-07', 0, 0), d('2026-12-08', 0, 0)], '2026-12-08', 5)).toEqual({ current: 0, record: 3 });
  });
  it('empty input', () => {
    expect(streakOf([], '2026-12-08', 5)).toEqual({ current: 0, record: 0 });
  });
});

describe('monthPct', () => {
  it('only closed days with a target count', () => {
    const days = [
      d('2026-12-01', 2, 1900, null), // before first check-in: ignored
      d('2026-12-02', 2, 1900), d('2026-12-03', 2, 2500), d('2026-12-04', 2, 1900), d('2026-12-05', 2, 1900),
      d('2026-12-06', 2, 1900), // today: ignored
    ];
    expect(monthPct(days, '2026-12-06', 5)).toBe(75);
  });
  it('null when there is no closed day yet', () => {
    expect(monthPct([d('2026-12-01', 2, 1900)], '2026-12-01', 5)).toBeNull();
  });
});
