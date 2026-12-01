import { describe, it, expect } from 'vitest';
import { mergeWeightSeries, weeklyWeighIns } from './weight-series.js';

describe('mergeWeightSeries', () => {
  const cases: { name: string; weighIns: { date: string; weightKg: number; fasting: boolean }[]; checkIns: { date: string; weightKg: number }[]; expected: unknown[] }[] = [
    { name: 'empty', weighIns: [], checkIns: [], expected: [] },
    {
      name: 'union sorted ascending',
      weighIns: [{ date: '2026-12-03', weightKg: 83.6, fasting: true }],
      checkIns: [{ date: '2026-12-05', weightKg: 83 }, { date: '2026-12-01', weightKg: 84 }],
      expected: [
        { date: '2026-12-01', weightKg: 84, source: 'CHECK_IN', fasting: null },
        { date: '2026-12-03', weightKg: 83.6, source: 'WEIGH_IN', fasting: true },
        { date: '2026-12-05', weightKg: 83, source: 'CHECK_IN', fasting: null },
      ],
    },
    {
      name: 'same day: weigh-in wins',
      weighIns: [{ date: '2026-12-01', weightKg: 83.8, fasting: false }],
      checkIns: [{ date: '2026-12-01', weightKg: 84 }],
      expected: [{ date: '2026-12-01', weightKg: 83.8, source: 'WEIGH_IN', fasting: false }],
    },
  ];
  it.each(cases)('$name', ({ weighIns, checkIns, expected }) => {
    expect(mergeWeightSeries(weighIns, checkIns)).toEqual(expected);
  });
});

describe('weeklyWeighIns (Mon–Sun, target 3)', () => {
  // 2026-11-30 is a Monday; 2026-12-06 a Sunday.
  const cases: { name: string; today: string; dates: string[]; thisWeek: number; streak: number }[] = [
    { name: 'nothing', today: '2026-12-02', dates: [], thisWeek: 0, streak: 0 },
    { name: 'Monday and Sunday belong to the same week', today: '2026-12-06', dates: ['2026-11-30', '2026-12-06'], thisWeek: 2, streak: 0 },
    { name: 'previous Sunday is last week', today: '2026-11-30', dates: ['2026-11-29', '2026-11-30'], thisWeek: 1, streak: 0 },
    { name: 'current week counts only once complete', today: '2026-12-04', dates: ['2026-11-30', '2026-12-01', '2026-12-02'], thisWeek: 3, streak: 1 },
    {
      name: 'incomplete current week keeps last weeks streak',
      today: '2026-12-01',
      dates: ['2026-11-16', '2026-11-18', '2026-11-22', '2026-11-23', '2026-11-25', '2026-11-29', '2026-11-30'],
      thisWeek: 1, streak: 2,
    },
    {
      name: 'a gap week breaks the streak',
      today: '2026-12-07',
      dates: ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-30', '2026-12-01', '2026-12-02'],
      thisWeek: 0, streak: 1,
    },
    { name: 'future dates ignored', today: '2026-12-01', dates: ['2026-12-02', '2026-12-03', '2026-12-04'], thisWeek: 0, streak: 0 },
  ];
  it.each(cases)('$name', ({ today, dates, thisWeek, streak }) => {
    expect(weeklyWeighIns(dates, today)).toEqual({ weighInsThisWeek: thisWeek, weeklyTarget: 3, weeklyStreak: streak });
  });
});
