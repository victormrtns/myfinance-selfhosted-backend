import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import { prisma } from '../../shared/db/prisma.js';
import { addDays, monthKey, todayLocal } from '../../shared/dates.js';
import { setQuoteFetcher } from '../quotes/quotes.service.js';
import { defaultCloseMonth } from './reports.service.js';
import { goalReport, projection, sortReports, type GoalView } from './goals-report.js';

const TODAY = '2027-07-01';
// Reserve: 0 → 60 000 over 2027-01-01..2027-12-31.
const goal = (p: Partial<GoalView>): GoalView => ({
  id: 'g', title: 'G', unit: 'BRL', kind: 'CUSTOM', target: 60000, startValue: 0, startDate: '2027-01-01', activeDeadline: '2027-12-31',
  current: 30000, expected: 30000, status: 'ON_TRACK', progressPct: 50, monthlyPace: 5000, ...p,
});
const weight = (p: Partial<GoalView>) => goal({ kind: 'WEIGHT', unit: 'kg', target: 77, startValue: 90, ...p });

describe('projection', () => {
  it.each<[string, GoalView, number, { date: string; value: number }, object]>([
    ['already reached', goal({}), 60000, { date: '2027-05-02', value: 50000 }, { kind: 'REACHED', pctAtDeadline: 100 }],
    ['weight already below the target', weight({}), 76.5, { date: '2027-05-02', value: 80 }, { kind: 'REACHED' }],
    ['no progress in the window: stays where it is', goal({}), 30000, { date: '2027-05-02', value: 30000 }, { kind: 'NO_PROGRESS', arrival: null, valueAtDeadline: 30000, pctAtDeadline: 50 }],
    ['went backwards counts as no progress', goal({}), 29000, { date: '2027-05-02', value: 31000 }, { kind: 'NO_PROGRESS', pctAtDeadline: 48 }],
    // +12 000 in 60 days = 200/day; 30 000 left = 150 days → 2027-11-28, before the deadline.
    ['ahead: arrives before the deadline', goal({}), 30000, { date: '2027-05-02', value: 18000 }, { kind: 'ARRIVES', arrival: '2027-11-28', valueAtDeadline: 60000, pctAtDeadline: 100 }],
    // +6 000 in 60 days = 100/day; 183 days left → 48 300 = 81%.
    ['behind: falls short, value and % at the deadline', goal({}), 30000, { date: '2027-05-02', value: 24000 }, { kind: 'SHORT', arrival: null, valueAtDeadline: 48300, pctAtDeadline: 81 }],
    // −1.2 kg in 60 days = 0.02/day; 183 days → 81.34 kg, 66% of the way 90 → 77.
    ['weight going down too slowly', weight({}), 85, { date: '2027-05-02', value: 86.2 }, { kind: 'SHORT', valueAtDeadline: 81.34, pctAtDeadline: 67 }],
    ['deadline passed: short at the current value', goal({ activeDeadline: '2027-06-30' }), 30000, { date: '2027-05-02', value: 24000 }, { kind: 'SHORT', valueAtDeadline: 30000 }],
  ])('%s', (_, g, current, base, expected) => {
    expect(projection(g, current, base, TODAY)).toMatchObject(expected);
  });
});

describe('goalReport', () => {
  it('pace: current vs expected today, signed difference, status from the goal', () => {
    expect(goalReport(goal({ current: 25000, expected: 30000, status: 'BEHIND' }), TODAY, 20000, [])).toMatchObject({ current: 25000, expected: 30000, diff: -5000, status: 'BEHIND' });
    expect(goalReport(weight({ current: 86.6, expected: 85.4, status: 'BEHIND' }), TODAY, 87, [])).toMatchObject({ diff: 1.2, status: 'BEHIND' });
  });
  it('no data: no difference, projection or real line, but the ideal line stays', () => {
    const r = goalReport(goal({ current: 0, status: 'NO_DATA' }), TODAY, null, [{ date: '2027-05-31', value: 0 }]);
    expect(r).toMatchObject({ status: 'NO_DATA', diff: null, lead: null, projection: null, real: [] });
    expect(r.ideal).toEqual([{ date: '2027-01-01', value: 0 }, { date: '2027-12-31', value: 60000 }]);
  });
  it('real line: start, month ends with data inside the period, today', () => {
    const r = goalReport(goal({}), TODAY, 20000, [{ date: '2026-12-31', value: 0 }, { date: '2027-05-31', value: 25000 }, { date: '2027-06-30', value: null }]);
    expect(r.real).toEqual([{ date: '2027-01-01', value: 0 }, { date: '2027-05-31', value: 25000 }, { date: TODAY, value: 30000 }]);
  });
  it('pace counts from the start when the goal began inside the window or had no value then', () => {
    // started 2027-06-01 at 0, 30 000 in 30 days → 1 000/day → arrives in 30 days
    expect(goalReport(goal({ startDate: '2027-06-01' }), TODAY, 99999, []).projection).toMatchObject({ kind: 'ARRIVES', arrival: '2027-07-31' });
    expect(goalReport(weight({ current: 85, startDate: '2027-01-01' }), TODAY, null, []).projection).toMatchObject({ kind: 'SHORT' });
  });
});

describe('sortReports', () => {
  it('most behind first, most ahead last, no data at the end, weight compared by share of the way', () => {
    const items = [
      goalReport(goal({ id: 'ahead', current: 36000, status: 'AHEAD' }), TODAY, null, []), // +10% of the way
      goalReport(goal({ id: 'none', status: 'NO_DATA' }), TODAY, null, []),
      goalReport(weight({ id: 'w-behind', current: 86.6, expected: 85.3, status: 'BEHIND' }), TODAY, null, []), // −10% of 13 kg
      goalReport(goal({ id: 'on', current: 29000, status: 'ON_TRACK' }), TODAY, null, []), // −1.7%
      goalReport(goal({ id: 'behind', current: 21000, status: 'BEHIND' }), TODAY, null, []), // −15%
    ];
    expect(sortReports(items).map((x) => x.id)).toEqual(['behind', 'w-behind', 'on', 'ahead', 'none']);
  });
});

describe('defaultCloseMonth', () => {
  it.each([['2027-02-01', '2027-01'], ['2027-02-03', '2027-01'], ['2027-02-04', '2027-02'], ['2027-01-02', '2026-12'], ['2027-01-31', '2027-01']])('%s → %s', (today, m) => {
    expect(defaultCloseMonth(today)).toBe(m);
  });
});

describe('GET /reports/goals and /reports/month-close', async () => {
  const app = await buildTestApp();
  const h = authHeader();
  beforeEach(async () => { await resetDb(); setQuoteFetcher({ latest: async (pairs) => Object.fromEntries(pairs.map((p) => [p, p === 'EUR-BRL' ? 6 : 500000])), daily: async () => [] }); });
  afterAll(async () => { setQuoteFetcher(); await app.close(); });
  const get = (url: string, headers = h) => app.inject({ method: 'GET', url, headers });
  const T = todayLocal();

  it('goals: every goal with pace fields, sorted, no-data last; another user never shows', async () => {
    const other = await prisma.user.create({ data: { email: 'other@example.com', firebaseUid: 'uid-other' } });
    await prisma.goal.create({ data: { userId: other.id, kind: 'CUSTOM', title: 'Alheia', target: 10, unit: 'x', startValue: 0, startDate: new Date('2026-01-01'), deadline: new Date('2027-12-31') } });
    const goal = (await app.inject({ method: 'POST', url: '/goals', headers: h, payload: { title: 'Livros', target: 10, unit: 'livros', startValue: 0, startDate: addDays(T, -30), deadline: addDays(T, 300), aggregation: 'SUM' } })).json();
    await app.inject({ method: 'POST', url: `/goals/${goal.id}/entries`, headers: h, payload: { date: T, value: 5 } });
    const r = await get('/reports/goals');
    expect(r.statusCode).toBe(200);
    const { today, goals } = r.json();
    expect(today).toBe(T);
    expect(goals.map((g: { title: string }) => g.title)).not.toContain('Alheia');
    expect(goals).toHaveLength(6);
    expect(goals[0]).toMatchObject({ title: 'Livros', current: 5, status: 'AHEAD', projection: { kind: 'ARRIVES', arrival: addDays(T, 30) } });
    expect(goals[0].real.at(-1)).toEqual({ date: T, value: 5 });
    expect(goals.slice(1).every((g: { status: string }) => g.status === 'NO_DATA')).toBe(true);
    expect((await get('/reports/goals', { authorization: 'Bearer nope' })).statusCode).toBe(401);
  });

  it('month close: blocks with the previous month, only this user, default month and validation', async () => {
    const other = await prisma.user.create({ data: { email: 'other@example.com', firebaseUid: 'uid-other' } });
    await prisma.trainingSession.create({ data: { userId: other.id, date: new Date(`${T}T00:00:00Z`), type: 'JIU' } });
    const acc = await prisma.account.create({ data: { userId: other.id, name: 'X' } });
    await prisma.transaction.create({ data: { userId: other.id, accountId: acc.id, kind: 'INCOME', amount: '999', date: new Date(`${T}T00:00:00Z`), description: 'x' } });
    await app.inject({ method: 'POST', url: '/training', headers: h, payload: { date: T, type: 'GYM', durationMin: 60 } });
    const m = monthKey(T);
    const r = await get(`/reports/month-close?month=${m}`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      month: m, asOf: T,
      finance: { income: '0.00', expenses: '0.00', balance: '0.00', prev: { income: '0.00' } },
      training: { jiu: 0, gym: 1, minutes: 60, prev: { jiu: 0, gym: 0, minutes: 0 } },
      saved: { total: '0.00', prev: '0.00' },
      portfolio: { valueBrl: '0.00', prev: { valueBrl: '0.00' } },
      medals: { prevCount: 0 },
      goals: { onPace: expect.any(Number), total: expect.any(Number) },
    });
    expect((await get('/reports/month-close')).json().month).toBe(defaultCloseMonth(T));
    expect((await get('/reports/month-close?month=2026-13')).statusCode).toBe(400);
    expect((await get(`/reports/month-close?month=${monthKey(addDays(`${m}-28`, 10))}`)).statusCode).toBe(400);
  });
});
