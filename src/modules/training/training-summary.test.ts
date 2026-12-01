import { describe, it, expect } from 'vitest';
import { trainingSummary, type Session } from './training-summary.js';

const s = (date: string, type: 'JIU' | 'GYM' = 'JIU'): Session => ({ date, type });
// 2027-01-04 is a Monday; 2027-01-10 its Sunday.
const week = (mon: string, n: number) => Array.from({ length: n }, (_, i) => s(`${mon.slice(0, 8)}${String(+mon.slice(8) + i).padStart(2, '0')}`));

describe('trainingSummary counts', () => {
  const sessions = [
    s('2026-12-30'), s('2026-12-31', 'GYM'), // Dec 2026, same week as 2027-01-01..03
    s('2027-01-01'), s('2027-01-01', 'GYM'), s('2027-01-03', 'GYM'),
    s('2027-01-04'), s('2027-01-10', 'GYM'),
    s('2027-02-01'),
  ];
  it.each([
    // Sessions after `date` never count: the summary is "as of" that day.
    ['2027-01-02', { JIU: 1, GYM: 1 }, { JIU: 1, GYM: 1 }, { JIU: 2, GYM: 2 }],
    ['2027-01-07', { JIU: 2, GYM: 2 }, { JIU: 2, GYM: 2 }, { JIU: 1, GYM: 0 }],
    ['2027-02-03', { JIU: 3, GYM: 3 }, { JIU: 1, GYM: 0 }, { JIU: 1, GYM: 0 }],
    ['2026-12-31', { JIU: 1, GYM: 1 }, { JIU: 1, GYM: 1 }, { JIU: 1, GYM: 1 }],
    ['2027-01-10', { JIU: 2, GYM: 3 }, { JIU: 2, GYM: 3 }, { JIU: 1, GYM: 1 }],
  ])('on %s', (date, year, month, wk) => {
    expect(trainingSummary(sessions, date)).toMatchObject({ year, month, week: wk, target: 150 });
  });
});

describe('weekly streaks (Mon–Sun, ≥3 sessions, both types summed)', () => {
  it.each<[string, Session[], string, number, number]>([
    ['empty', [], '2027-01-20', 0, 0],
    ['current week not yet at 3 → ends last week', [...week('2027-01-04', 3), s('2027-01-11')], '2027-01-13', 1, 1],
    ['current week reached 3 counts', [...week('2027-01-04', 3), ...week('2027-01-11', 3)], '2027-01-13', 2, 2],
    ['two types same day both count', [s('2027-01-04'), s('2027-01-04', 'GYM'), s('2027-01-05')], '2027-01-06', 1, 1],
    ['gap breaks the streak, best remembers', [...week('2027-01-04', 3), ...week('2027-01-11', 4), ...week('2027-01-25', 3)], '2027-01-27', 1, 2],
    ['last week missed → 0', [...week('2027-01-04', 3)], '2027-01-19', 0, 1],
    ['week of 2 is not enough', [...week('2027-01-04', 2)], '2027-01-08', 0, 0],
    ['sessions after date are ignored', [...week('2027-01-04', 3), ...week('2027-01-11', 3)], '2027-01-10', 1, 1],
  ])('%s', (_name, sessions, date, weeklyStreak, bestWeeklyStreak) => {
    expect(trainingSummary(sessions, date)).toMatchObject({ weeklyStreak, bestWeeklyStreak });
  });
});
