import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';

const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);

const post = (payload: object) =>
  app.inject({ method: 'POST', url: '/body/check-ins', headers: authHeader(), payload });

describe('body routes', () => {
  it('creates and lists check-ins newest first', async () => {
    expect((await post({ date: '2026-12-01', weightKg: 84, bodyFatPct: 21, basalKcal: 1850, kcalTarget: 2100 })).statusCode).toBe(201);
    await post({ date: '2027-01-05', weightKg: 82.4, kcalTarget: 2000 });
    const r = await app.inject({ method: 'GET', url: '/body/check-ins', headers: authHeader() });
    expect(r.json().map((c: { date: string }) => c.date)).toEqual(['2027-01-05', '2026-12-01']);
  });

  it('rejects a second check-in on the same date', async () => {
    await post({ date: '2026-12-01', weightKg: 84, kcalTarget: 2100 });
    expect((await post({ date: '2026-12-01', weightKg: 83, kcalTarget: 2100 })).statusCode).toBe(409);
    const other = (await post({ date: '2026-12-02', weightKg: 83, kcalTarget: 2100 })).json();
    const r = await app.inject({ method: 'PATCH', url: `/body/check-ins/${other.id}`, headers: authHeader(), payload: { date: '2026-12-01' } });
    expect(r.statusCode).toBe(409);
  });

  it('validates input', async () => {
    expect((await post({ date: '01/12/2026', weightKg: 84, kcalTarget: 2100 })).statusCode).toBe(400);
    expect((await post({ date: '2026-12-01', weightKg: -1, kcalTarget: 2100 })).statusCode).toBe(400);
    expect((await post({ date: '2026-13-45', weightKg: 84, kcalTarget: 2100 })).statusCode).toBe(400);
    expect((await post({ date: '2026-02-30', weightKg: 84, kcalTarget: 2100 })).statusCode).toBe(400);
  });

  it('summary uses the target valid today', async () => {
    await post({ date: '2026-11-01', weightKg: 85, kcalTarget: 2200 });
    await post({ date: '2026-11-20', weightKg: 84, kcalTarget: 2100 });
    const r = await app.inject({ method: 'GET', url: '/body/summary', headers: authHeader() });
    const s = r.json();
    expect(s.latest.weightKg).toBe(84);
    expect(s.kcalTargetToday).toBe(2100);
    expect(s.goal).toEqual({ targetKg: 77, deadline: '2027-05-31' });
    expect(s.history).toHaveLength(2);
  });

  it('updates and deletes', async () => {
    const id = (await post({ date: '2026-12-01', weightKg: 84, kcalTarget: 2100 })).json().id;
    const p = await app.inject({ method: 'PATCH', url: `/body/check-ins/${id}`, headers: authHeader(), payload: { weightKg: 83.5 } });
    expect(p.json().weightKg).toBe(83.5);
    expect((await app.inject({ method: 'DELETE', url: `/body/check-ins/${id}`, headers: authHeader() })).statusCode).toBe(204);
  });

  it('summary follows the edited WEIGHT goal', async () => {
    await post({ date: '2026-11-20', weightKg: 84, kcalTarget: 2100 });
    const goals = (await app.inject({ method: 'GET', url: '/goals', headers: authHeader() })).json().goals;
    const weight = goals.find((g: { kind: string }) => g.kind === 'WEIGHT');
    await app.inject({ method: 'PATCH', url: `/goals/${weight.id}`, headers: authHeader(), payload: { target: 75 } });
    const s = (await app.inject({ method: 'GET', url: '/body/summary', headers: authHeader() })).json();
    expect(s.goal).toEqual({ targetKg: 75, deadline: '2027-05-31' });
    expect(s.remainingKg).toBe(9);
  });
  it('the first check-in becomes the start of a WEIGHT goal seeded without one', async () => {
    await app.inject({ method: 'GET', url: '/goals', headers: authHeader() }); // seeds with startValue 77
    await post({ date: '2026-10-01', weightKg: 90, kcalTarget: 2000 });
    await post({ date: '2026-10-15', weightKg: 89, kcalTarget: 2000 });
    const g = (await app.inject({ method: 'GET', url: '/goals', headers: authHeader() })).json().goals.find((x: { kind: string }) => x.kind === 'WEIGHT');
    expect(g).toMatchObject({ startValue: 90, startDate: '2026-10-01', current: 89 });
    expect(g.status).not.toBe('BEHIND');
  });
});

describe('weigh-ins', () => {
  const put = (date: string, payload: object) =>
    app.inject({ method: 'PUT', url: `/body/weigh-ins/${date}`, headers: authHeader(), payload });
  const summary = async () => (await app.inject({ method: 'GET', url: '/body/summary', headers: authHeader() })).json();

  it('upserts by date, lists newest first, filters by range and deletes', async () => {
    const r = await put('2026-11-02', { weightKg: 85.2 });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ date: '2026-11-02', weightKg: 85.2, fasting: true, note: null });
    await put('2026-11-04', { weightKg: 85, fasting: false, note: 'pós treino' });
    const again = (await put('2026-11-02', { weightKg: 85.1 })).json();
    expect(again.weightKg).toBe(85.1);
    const all = (await app.inject({ method: 'GET', url: '/body/weigh-ins', headers: authHeader() })).json();
    expect(all.map((w: { date: string }) => w.date)).toEqual(['2026-11-04', '2026-11-02']);
    const ranged = (await app.inject({ method: 'GET', url: '/body/weigh-ins?from=2026-11-03&to=2026-11-30', headers: authHeader() })).json();
    expect(ranged).toHaveLength(1);
    expect((await app.inject({ method: 'DELETE', url: '/body/weigh-ins/2026-11-04', headers: authHeader() })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: '/body/weigh-ins/2026-11-04', headers: authHeader() })).statusCode).toBe(404);
  });

  it('validates input', async () => {
    expect((await put('2026-02-30', { weightKg: 80 })).statusCode).toBe(400);
    expect((await put('2026-11-02', { weightKg: 29 })).statusCode).toBe(400);
    expect((await put('2026-11-02', { weightKg: 301 })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/body/weigh-ins?from=ontem', headers: authHeader() })).statusCode).toBe(400);
  });

  it('summary, history and the WEIGHT goal use the merged series', async () => {
    await app.inject({ method: 'GET', url: '/goals', headers: authHeader() }); // seeds WEIGHT with startValue 77
    await put('2026-10-01', { weightKg: 90 });
    await post({ date: '2026-10-15', weightKg: 89, kcalTarget: 2000 });
    await put('2026-10-15', { weightKg: 88.6 });
    await put('2026-10-20', { weightKg: 88.4, fasting: false });
    const s = await summary();
    expect(s.currentKg).toBe(88.4);
    expect(s.latest.weightKg).toBe(89); // latest check-in stays for kcal/body fat
    expect(s.history).toEqual([
      { date: '2026-10-01', weightKg: 90, source: 'WEIGH_IN', fasting: true, bodyFatPct: null },
      { date: '2026-10-15', weightKg: 88.6, source: 'WEIGH_IN', fasting: true, bodyFatPct: null },
      { date: '2026-10-20', weightKg: 88.4, source: 'WEIGH_IN', fasting: false, bodyFatPct: null },
    ]);
    expect(s).toMatchObject({ weeklyTarget: 3, weighInsThisWeek: 0, weeklyStreak: 0 });
    const g = (await app.inject({ method: 'GET', url: '/goals', headers: authHeader() })).json().goals.find((x: { kind: string }) => x.kind === 'WEIGHT');
    expect(g).toMatchObject({ startValue: 90, startDate: '2026-10-01', current: 88.4 });
  });
});
