import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import * as dates from '../../shared/dates.js';

const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(async () => {
  await resetDb();
  vi.spyOn(dates, 'todayLocal').mockReturnValue('2026-12-05');
  await app.inject({ method: 'POST', url: '/body/check-ins', headers: authHeader(),
    payload: { date: '2026-12-01', weightKg: 84, kcalTarget: 2000 } });
});

const food = async (q: string) =>
  (await app.inject({ method: 'GET', url: `/diet/foods?q=${encodeURIComponent(q)}`, headers: authHeader() })).json()[0];
const log = (payload: object) => app.inject({ method: 'POST', url: '/diet/logs', headers: authHeader(), payload });

describe('diet logs', () => {
  it('logs by grams and by unit with copied nutrients', async () => {
    const rice = await food('arroz tipo 1 cozido');
    const egg = await food('ovo inteiro cozido');
    const a = (await log({ date: '2026-12-04', meal: 'ALMOCO', foodId: rice.id, grams: 100 })).json();
    expect(a).toMatchObject({ grams: 100, kcal: rice.kcal100g });
    const b = (await log({ date: '2026-12-04', meal: 'CAFE', foodId: egg.id, quantity: 2 })).json();
    expect(b).toMatchObject({ grams: 100, quantity: 2, unitName: 'ovo' });
    expect(b.kcal).toBeCloseTo(egg.kcal100g, 2);
  });

  it('rejects quantity for a food without a unit, and both grams+quantity', async () => {
    const rice = await food('arroz integral cozido');
    expect((await log({ date: '2026-12-04', meal: 'ALMOCO', foodId: rice.id, quantity: 1 })).statusCode).toBe(400);
    expect((await log({ date: '2026-12-04', meal: 'ALMOCO', foodId: rice.id, grams: 1, quantity: 1 })).statusCode).toBe(400);
  });

  it('day view groups by meal and computes status', async () => {
    const rice = await food('arroz tipo 1 cozido');
    await log({ date: '2026-12-04', meal: 'ALMOCO', foodId: rice.id, grams: 200 });
    await log({ date: '2026-12-04', meal: 'JANTAR', foodId: rice.id, grams: 200 });
    const day = (await app.inject({ method: 'GET', url: '/diet/days/2026-12-04', headers: authHeader() })).json();
    expect(day.meals.ALMOCO).toHaveLength(1);
    expect(day.mealsLogged).toBe(2);
    expect(day.kcalTarget).toBe(2000);
    expect(day.limitKcal).toBe(2100);
    expect(day.status).toBe('IN');
  });

  it('rejects impossible dates and months with 400', async () => {
    const get = (url: string) => app.inject({ method: 'GET', url, headers: authHeader() });
    expect((await get('/diet/days/2026-02-30')).statusCode).toBe(400);
    expect((await get('/diet/streak?month=2026-13')).statusCode).toBe(400);
    const egg = await food('ovo inteiro cozido');
    expect((await log({ date: '2026-13-45', meal: 'CAFE', foodId: egg.id, grams: 50 })).statusCode).toBe(400);
  });

  it('repeat yesterday copies the meal', async () => {
    const egg = await food('ovo inteiro cozido');
    await log({ date: '2026-12-04', meal: 'CAFE', foodId: egg.id, quantity: 2 });
    const r = await app.inject({ method: 'POST', url: '/diet/days/2026-12-05/meals/CAFE/repeat-yesterday', headers: authHeader() });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toHaveLength(1);
    const today = (await app.inject({ method: 'GET', url: '/diet/days/2026-12-05', headers: authHeader() })).json();
    expect(today.meals.CAFE[0]).toMatchObject({ quantity: 2, unitName: 'ovo' });
    expect(today.status).toBe('IN_PROGRESS');
  });

  it('repeat yesterday twice (double tap) does not duplicate', async () => {
    const egg = await food('ovo inteiro cozido');
    await log({ date: '2026-12-04', meal: 'CAFE', foodId: egg.id, quantity: 2 });
    const url = '/diet/days/2026-12-05/meals/CAFE/repeat-yesterday';
    await app.inject({ method: 'POST', url, headers: authHeader() });
    const again = await app.inject({ method: 'POST', url, headers: authHeader() });
    expect(again.json()).toHaveLength(0);
    const today = (await app.inject({ method: 'GET', url: '/diet/days/2026-12-05', headers: authHeader() })).json();
    expect(today.meals.CAFE).toHaveLength(1);
  });

  it('a check-in mid-month changes the target from its date on', async () => {
    await app.inject({ method: 'POST', url: '/body/check-ins', headers: authHeader(),
      payload: { date: '2026-12-03', weightKg: 83, kcalTarget: 500 } });
    const rice = await food('arroz tipo 1 cozido'); // ~128 kcal / 100 g → 768 kcal/day
    for (const date of ['2026-12-02', '2026-12-03']) {
      await log({ date, meal: 'ALMOCO', foodId: rice.id, grams: 300 });
      await log({ date, meal: 'JANTAR', foodId: rice.id, grams: 300 });
    }
    const s = (await app.inject({ method: 'GET', url: '/diet/streak?month=2026-12', headers: authHeader() })).json();
    expect(s.days.slice(1, 3).map((d: { status: string }) => d.status)).toEqual(['IN', 'OUT']);
    expect(s.current).toBe(0);
    expect(s.record).toBe(1);
  });

  it('streak and month percentage', async () => {
    const rice = await food('arroz tipo 1 cozido'); // ~128 kcal / 100 g
    for (const date of ['2026-12-02', '2026-12-03', '2026-12-04']) {
      await log({ date, meal: 'ALMOCO', foodId: rice.id, grams: 300 });
      await log({ date, meal: 'JANTAR', foodId: rice.id, grams: 300 });
    }
    const s = (await app.inject({ method: 'GET', url: '/diet/streak?month=2026-12', headers: authHeader() })).json();
    expect(s).toMatchObject({ current: 3, record: 3, month: '2026-12' });
    // closed days with target: 01 (out: no meals), 02, 03, 04 (in) → 75%
    expect(s.monthPct).toBe(75);
    expect(s.days).toHaveLength(31);
    expect(s.days[4]).toEqual({ date: '2026-12-05', status: 'IN_PROGRESS' });
  });

  it('settings change the margin', async () => {
    await app.inject({ method: 'PUT', url: '/diet/settings', headers: authHeader(), payload: { marginPct: 10 } });
    const day = (await app.inject({ method: 'GET', url: '/diet/days/2026-12-04', headers: authHeader() })).json();
    expect(day.limitKcal).toBe(2200);
  });

  it('edits and deletes an entry', async () => {
    const rice = await food('arroz tipo 1 cozido');
    const id = (await log({ date: '2026-12-04', meal: 'ALMOCO', foodId: rice.id, grams: 100 })).json().id;
    const p = await app.inject({ method: 'PATCH', url: `/diet/logs/${id}`, headers: authHeader(), payload: { grams: 50 } });
    expect(p.json().kcal).toBeCloseTo(rice.kcal100g / 2, 2);
    expect((await app.inject({ method: 'DELETE', url: `/diet/logs/${id}`, headers: authHeader() })).statusCode).toBe(204);
  });
});
