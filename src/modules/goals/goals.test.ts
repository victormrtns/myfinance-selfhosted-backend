import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import { prisma } from '../../shared/db/prisma.js';
import { addDays, monthKey, todayLocal } from '../../shared/dates.js';

const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);

const h = authHeader();
const getGoals = async () => (await app.inject({ method: 'GET', url: '/goals', headers: h })).json();
const byKind = async (kind: string) => (await getGoals()).goals.find((g: { kind: string }) => g.kind === kind);
const createGoal = (payload: object) => app.inject({ method: 'POST', url: '/goals', headers: h, payload });
const addEntry = (id: string, payload: object) => app.inject({ method: 'POST', url: `/goals/${id}/entries`, headers: h, payload });

describe('goals', () => {
  it('seeds the five fixed goals and the Spain reserve once, even on parallel first calls', async () => {
    await app.inject({ method: 'GET', url: '/body/check-ins', headers: h }); // creates the user without seeding
    await Promise.all([getGoals(), getGoals()]);
    const r = await getGoals();
    expect(r.goals.map((g: { kind: string }) => g.kind)).toEqual(['SPAIN_RESERVE', 'BTC_SATS', 'TRAINING_JIU', 'TRAINING_GYM', 'WEIGHT']);
    expect(await prisma.goal.count()).toBe(5);
    expect(await prisma.reserve.count()).toBe(1);
    const spain = r.goals[0];
    expect(spain).toMatchObject({ title: 'Reserva Espanha', target: 70000, unit: 'BRL', deadline: '2027-06-30', deadlineMax: '2027-08-30', current: 0 });
  });

  it('month summary skips goals without data (weight with no check-in)', async () => {
    const r = await getGoals();
    expect(r.month).toBe(monthKey(todayLocal()));
    expect(r.goals.find((g: { kind: string }) => g.kind === 'WEIGHT').current).toBeNull();
    expect(r.total).toBe(0); // fresh user: nothing has data yet, so nothing is "on pace"
    expect(r.onPace).toBe(0);
    expect(r.goals.map((g: { status: string }) => g.status)).toEqual(Array(5).fill('NO_DATA'));
  });

  it('a goal with data counts again once it has a data point', async () => {
    await app.inject({ method: 'POST', url: '/body/check-ins', headers: h, payload: { date: todayLocal(), weightKg: 85, kcalTarget: 2200 } });
    const r = await getGoals();
    expect(r.goals.find((g: { kind: string }) => g.kind === 'WEIGHT').status).not.toBe('NO_DATA');
    expect(r.total).toBe(1);
  });

  it('weight goal starts at the first check-in and reads the latest one', async () => {
    await app.inject({ method: 'POST', url: '/body/check-ins', headers: h, payload: { date: '2026-11-01', weightKg: 85, kcalTarget: 2200 } });
    await app.inject({ method: 'POST', url: '/body/check-ins', headers: h, payload: { date: '2026-11-20', weightKg: 84, kcalTarget: 2100 } });
    expect(await byKind('WEIGHT')).toMatchObject({ startValue: 85, startDate: '2026-11-01', target: 77, current: 84 });
  });

  it('creates a custom SUM goal and adds entries', async () => {
    const c = await createGoal({ title: 'Livros', target: 12, unit: 'livros', deadline: '2027-12-31' });
    expect(c.statusCode).toBe(201);
    expect(c.json()).toMatchObject({ kind: 'CUSTOM', aggregation: 'SUM', startValue: 0, current: 0, startDate: todayLocal() });
    const id = c.json().id;
    expect((await addEntry(id, { date: todayLocal(), value: 1 })).statusCode).toBe(201);
    await addEntry(id, { date: todayLocal(), value: 2, note: 'Duna' });
    expect((await byKind('CUSTOM')).current).toBe(3);
    const entries = (await app.inject({ method: 'GET', url: `/goals/${id}/entries`, headers: h })).json();
    expect(entries).toHaveLength(2);
    expect(entries[0]).toHaveProperty('value');
  });

  it('custom LAST goal uses the latest entry', async () => {
    const id = (await createGoal({ title: 'Cintura', target: 80, unit: 'cm', deadline: '2027-06-30', startValue: 90, aggregation: 'LAST' })).json().id;
    await addEntry(id, { date: addDays(todayLocal(), -2), value: 88 });
    await addEntry(id, { date: todayLocal(), value: 86 });
    expect((await byKind('CUSTOM')).current).toBe(86);
  });

  it('deletes an entry', async () => {
    const id = (await createGoal({ title: 'Livros', target: 12, unit: 'livros', deadline: '2027-12-31' })).json().id;
    const e = (await addEntry(id, { date: todayLocal(), value: 1 })).json();
    expect((await app.inject({ method: 'DELETE', url: `/goals/${id}/entries/${e.id}`, headers: h })).statusCode).toBe(204);
    expect((await byKind('CUSTOM')).current).toBe(0);
  });

  it('fixed goals take no entries, cannot be deleted and keep unit/aggregation', async () => {
    const spain = await byKind('SPAIN_RESERVE');
    expect((await addEntry(spain.id, { date: todayLocal(), value: 1 })).statusCode).toBe(400);
    expect((await app.inject({ method: 'DELETE', url: `/goals/${spain.id}`, headers: h })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: `/goals/${spain.id}`, headers: h, payload: { unit: 'EUR' } })).statusCode).toBe(400);
  });

  it('edits a fixed goal and validates the deadline window', async () => {
    const spain = await byKind('SPAIN_RESERVE');
    const p = await app.inject({ method: 'PATCH', url: `/goals/${spain.id}`, headers: h, payload: { target: 80000 } });
    expect(p.json().target).toBe(80000);
    const bad = await app.inject({ method: 'PATCH', url: `/goals/${spain.id}`, headers: h, payload: { deadlineMax: '2027-06-01' } });
    expect(bad.statusCode).toBe(400);
    expect((await createGoal({ title: 'X', target: 1, unit: 'u', startDate: '2027-02-01', deadline: '2027-01-01' })).statusCode).toBe(400);
  });

  it('deletes a custom goal', async () => {
    const id = (await createGoal({ title: 'Livros', target: 12, unit: 'livros', deadline: '2027-12-31' })).json().id;
    expect((await app.inject({ method: 'DELETE', url: `/goals/${id}`, headers: h })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/goals/${id}`, headers: h })).statusCode).toBe(404);
  });

  it('validates input', async () => {
    expect((await createGoal({ title: '', target: 12, unit: 'livros', deadline: '2027-12-31' })).statusCode).toBe(400);
    expect((await createGoal({ title: 'A', target: -1, unit: 'livros', deadline: '2027-12-31' })).statusCode).toBe(400);
    expect((await createGoal({ title: 'A', target: 1, unit: 'livros', deadline: '2027-02-30' })).statusCode).toBe(400);
  });
});

describe('settings', () => {
  it('defaults the Spain date to 2027-10-01 and saves a new one', async () => {
    expect((await app.inject({ method: 'GET', url: '/settings', headers: h })).json()).toEqual({ spainDate: '2027-10-01' });
    const p = await app.inject({ method: 'PUT', url: '/settings', headers: h, payload: { spainDate: '2027-09-15' } });
    expect(p.json()).toEqual({ spainDate: '2027-09-15' });
    expect((await app.inject({ method: 'GET', url: '/settings', headers: h })).json()).toEqual({ spainDate: '2027-09-15' });
    expect((await app.inject({ method: 'PUT', url: '/settings', headers: h, payload: { spainDate: '01/10/2027' } })).statusCode).toBe(400);
  });
});
