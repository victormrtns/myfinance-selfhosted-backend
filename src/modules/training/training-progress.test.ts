import { describe, it, expect } from 'vitest';
import { trainingProgress, type ProgressInput } from './training-progress.js';
import { addDays } from '../../shared/dates.js';

type S = ProgressInput['sessions'][number];
const s = (date: string, type: S['type'] = 'JIU', durationMin: number | null = null): S => ({ date, type, durationMin });
const w = (date: string, weightKg: number) => ({ date, weightKg });
const d = (date: string, status: ProgressInput['diet'][number]['status']) => ({ date, status });
const input = (p: Partial<ProgressInput>): ProgressInput => ({ sessions: [], weights: [], fat: [], diet: [], ...p });
// 2027-01-04 is a Monday.

describe('trainingProgress weeks', () => {
  it.each<[string, Partial<ProgressInput>, string, number, object[]]>([
    ['week with no weigh-in → weightKg null; no training → zeros', {
      sessions: [s('2027-01-04', 'JIU', 90), s('2027-01-05', 'GYM', 60), s('2027-01-06', 'GYM')],
      weights: [w('2027-01-05', 90), w('2027-01-07', 89.5)],
    }, '2027-01-12', 2, [
      { start: '2027-01-04', jiu: 1, gym: 2, minutes: 150, weightKg: 89.5, dietPct: null },
      { start: '2027-01-11', jiu: 0, gym: 0, minutes: 0, weightKg: null, dietPct: null },
    ]],
    ['crossing the year boundary: week Mon 2026-12-28 holds 2027-01-01', {
      sessions: [s('2026-12-30'), s('2027-01-01', 'GYM'), s('2027-01-04')],
      weights: [w('2027-01-03', 88)],
    }, '2027-01-04', 2, [
      { start: '2026-12-28', jiu: 1, gym: 1, weightKg: 88 },
      { start: '2027-01-04', jiu: 1, gym: 0, weightKg: null },
    ]],
    ['dietPct ignores days without a target, in progress or future', {
      diet: [d('2027-01-04', 'IN'), d('2027-01-05', 'OUT'), d('2027-01-06', 'NO_TARGET'), d('2027-01-07', 'IN'), d('2027-01-08', 'IN_PROGRESS'), d('2027-01-09', 'FUTURE'), d('2027-01-11', 'NO_TARGET')],
    }, '2027-01-12', 2, [{ dietPct: 67 }, { dietPct: null }]],
    ['data after date is ignored', {
      sessions: [s('2027-01-04'), s('2027-01-06')], weights: [w('2027-01-04', 90), w('2027-01-06', 89)], diet: [d('2027-01-06', 'IN')],
    }, '2027-01-05', 1, [{ jiu: 1, weightKg: 90, dietPct: null }]],
  ])('%s', (_n, p, date, weeks, expected) => {
    const r = trainingProgress(input(p), date, weeks).weeks;
    expect(r).toHaveLength(expected.length);
    expected.forEach((e, i) => expect(r[i]).toMatchObject(e));
  });
});

describe('trainingProgress months, summary and records', () => {
  const p = input({
    sessions: [s('2026-12-28', 'JIU', 60), s('2026-12-29'), s('2026-12-30'), s('2026-12-31'), s('2027-01-04', 'GYM', 45), s('2027-01-05')],
    weights: [w('2026-12-20', 92), w('2026-12-31', 91), w('2027-01-02', 90.4), w('2027-01-10', 89.9)],
    fat: [{ date: '2026-12-15', bodyFatPct: 25 }, { date: '2027-01-02', bodyFatPct: 24.5 }, { date: '2027-01-09', bodyFatPct: 23.8 }],
    diet: [d('2026-12-30', 'OUT'), d('2027-01-04', 'IN'), d('2027-01-05', 'OUT')],
  });
  const r = trainingProgress(p, '2027-01-10', 12);

  it('month vs prevMonth crosses the year', () => {
    expect(r.month).toEqual({ month: '2027-01', trainings: 2, minutes: 45, dietPct: 50, weightChangeKg: -1.1 });
    expect(r.prevMonth).toEqual({ month: '2026-12', trainings: 4, minutes: 60, dietPct: 0, weightChangeKg: -1 });
  });
  it('summary counts from 2027-01-01 only', () => {
    expect(r.summary).toEqual({ since: '2027-01-01', kgLost: 0.5, trainings: 2, dietPct: 50, fatPct: 23.8, fatChangePct: -0.7 });
  });
  it('summary is null-safe before 2027', () => {
    expect(trainingProgress(p, '2026-12-31', 4).summary).toEqual({ since: '2027-01-01', kgLost: null, trainings: 0, dietPct: null, fatPct: 25, fatChangePct: null });
  });
  it('records: best week and month (earliest wins ties)', () => {
    expect(r.records).toEqual({ week: { start: '2026-12-28', trainings: 4 }, month: { month: '2026-12', trainings: 4 } });
    expect(trainingProgress(input({}), '2027-01-10', 4).records).toEqual({ week: null, month: null });
  });
});

describe('trainingProgress goodWeeks', () => {
  // n good weeks (3 trainings, all IN) losing 0.5 kg each, then m other weeks gaining 0.2 kg.
  const build = (good: number, other: number): ProgressInput => {
    const p = input({ weights: [w('2026-12-27', 90)] });
    let kg = 90;
    for (let i = 0; i < good + other; i++) {
      const mon = addDays('2027-01-04', 7 * i);
      const isGood = i < good;
      if (isGood) for (const k of [0, 1, 2]) { p.sessions.push(s(addDays(mon, k))); p.diet.push(d(addDays(mon, k), 'IN')); }
      else p.diet.push(d(mon, 'OUT'));
      kg += isGood ? -0.5 : 0.2;
      p.weights.push(w(addDays(mon, 6), Math.round(kg * 10) / 10));
    }
    return p;
  };
  it.each<[number, number, object | null]>([
    [4, 4, { goodAvgKg: -0.5, otherAvgKg: 0.2, goodWeeks: 4, otherWeeks: 4 }],
    [3, 5, null],
    [5, 3, null],
  ])('%i good / %i other', (good, other, expected) => {
    expect(trainingProgress(build(good, other), addDays('2027-01-04', 7 * (good + other) - 1), 12).goodWeeks).toEqual(expected);
  });
  it('a week with 3 trainings but diet below 80% is not good', () => {
    const p = build(4, 4);
    p.diet.push(d('2027-01-07', 'OUT'), d('2027-01-08', 'OUT')); // week 1: 3 IN / 5 → 60%
    expect(trainingProgress(p, '2027-02-28', 12).goodWeeks).toBeNull(); // 3 good weeks left → below 4
  });
});
