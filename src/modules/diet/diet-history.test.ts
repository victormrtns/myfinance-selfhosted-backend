import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import { dietHistory } from './diet-history.js';
import { addDays } from '../../shared/dates.js';
import * as dates from '../../shared/dates.js';
import { prisma } from '../../shared/db/prisma.js';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';

// 2027-01-04 is a Monday. A good day is 2 meals at 1800 of 2000.
const day = (date: string, kcal: number, target: number | null = 2000, meals = 2, protein = 100) =>
  ({ date, mealsLogged: kcal ? meals : 0, kcal, kcalTarget: target, protein });
const run = (from: string, n: number, kcal: number, target: number | null = 2000) =>
  Array.from({ length: n }, (_, i) => day(addDays(from, i), kcal, target));
const TODAY = '2027-06-01';

describe('dietHistory', () => {
  it('empty weeks give nulls, oldest first, no best/worst', () => {
    const h = dietHistory([], TODAY, 5, '2027-01-12', 2);
    expect(h.weeks).toEqual([
      { start: '2027-01-04', avgKcal: null, avgProtein: null, kcalTarget: null, dietPct: null },
      { start: '2027-01-11', avgKcal: null, avgProtein: null, kcalTarget: null, dietPct: null },
    ]);
    expect(h.months).toEqual([{ month: '2027-01', dietPct: null, bestStreak: 0, daysOut: 0 }]);
    expect(h.best).toBeNull();
    expect(h.worst).toBeNull();
  });

  it('week without target keeps averages, dietPct and target null', () => {
    const h = dietHistory(run('2027-01-04', 3, 1800, null), TODAY, 5, '2027-01-10', 1);
    expect(h.weeks[0]).toMatchObject({ avgKcal: 1800, avgProtein: 100, kcalTarget: null, dietPct: null });
  });

  it('averages only days with food logged; pct from IN/OUT', () => {
    const h = dietHistory([day('2027-01-04', 1800), day('2027-01-05', 2400), day('2027-01-06', 0)], TODAY, 5, '2027-01-10', 1);
    expect(h.weeks[0]).toMatchObject({ avgKcal: 2100, kcalTarget: 2000, dietPct: 33 });
  });

  it('streak crosses months and counts for both', () => {
    const facts = [...run('2027-01-29', 6, 1800), day('2027-02-04', 3000)];
    const h = dietHistory(facts, TODAY, 5, '2027-02-07', 2);
    expect(h.months).toEqual([
      { month: '2027-01', dietPct: 100, bestStreak: 3, daysOut: 0 },
      { month: '2027-02', dietPct: 75, bestStreak: 6, daysOut: 1 },
    ]);
  });

  it('best/worst ties go to the earliest week', () => {
    const facts = [...run('2027-01-04', 2, 1800), ...run('2027-01-11', 2, 1800), day('2027-01-18', 3000), day('2027-01-25', 3000)];
    const h = dietHistory(facts, TODAY, 5, '2027-01-25', 4);
    expect(h.best).toEqual({ start: '2027-01-04', dietPct: 100 });
    expect(h.worst).toEqual({ start: '2027-01-18', dietPct: 0 });
  });
});

const app = await buildTestApp();
afterAll(() => app.close());

describe('GET /diet/history', () => {
  beforeEach(async () => {
    await resetDb();
    vi.spyOn(dates, 'todayLocal').mockReturnValue('2027-01-20');
  });

  it("aggregates the user's logs and never leaks another user's", async () => {
    await app.inject({ method: 'GET', url: '/diet/settings', headers: authHeader() }); // creates owner
    const me = await prisma.user.findUniqueOrThrow({ where: { email: 'owner@example.com' } });
    const other = await prisma.user.create({ data: { email: 'other@example.com', firebaseUid: 'uid-other' } });
    const log = (userId: string, date: string, meal: 'CAFE' | 'ALMOCO', kcal: number) =>
      prisma.foodLog.create({ data: { userId, date: new Date(date), meal, foodName: 'x', grams: 100, kcal, protein: 10, carbs: 0, fat: 0 } });
    await prisma.bodyCheckIn.create({ data: { userId: me.id, date: new Date('2027-01-01'), weightKg: 84, kcalTarget: 2000 } });
    await prisma.bodyCheckIn.create({ data: { userId: other.id, date: new Date('2027-01-01'), weightKg: 84, kcalTarget: 100 } });
    await log(me.id, '2027-01-05', 'CAFE', 500);
    await log(me.id, '2027-01-05', 'ALMOCO', 700);
    await log(other.id, '2027-01-05', 'CAFE', 9000);
    await log(other.id, '2027-01-05', 'ALMOCO', 9000);
    const r = await app.inject({ method: 'GET', url: '/diet/history?weeks=2&date=2027-01-12', headers: authHeader() });
    expect(r.statusCode).toBe(200);
    expect(r.json().weeks[0]).toEqual({ start: '2027-01-04', avgKcal: 1200, avgProtein: 20, kcalTarget: 2000, dietPct: 14 });
    expect(r.json().months[0]).toMatchObject({ month: '2027-01', bestStreak: 1, daysOut: 11 });
  });
});
