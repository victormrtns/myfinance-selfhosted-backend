import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import { prisma } from '../../shared/db/prisma.js';

const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);

const post = (payload: object, email?: string) =>
  app.inject({ method: 'POST', url: '/training', headers: authHeader(email), payload });
const get = (url: string) => app.inject({ method: 'GET', url, headers: authHeader() });

describe('training routes', () => {
  it('POST creates (201), repeats idempotently (200) and keeps fields not sent', async () => {
    const a = await post({ date: '2027-01-04', type: 'JIU', durationMin: 90, note: 'drills' });
    expect(a.statusCode).toBe(201);
    const b = await post({ date: '2027-01-04', type: 'JIU' });
    expect(b.statusCode).toBe(200);
    expect(b.json()).toEqual({ id: a.json().id, date: '2027-01-04', type: 'JIU', durationMin: 90, note: 'drills' });
    expect((await post({ date: '2027-01-04', type: 'GYM' })).statusCode).toBe(201);
    expect((await get('/training')).json()).toHaveLength(2);
  });

  it('validates input', async () => {
    expect((await post({ date: '2027-02-30', type: 'JIU' })).statusCode).toBe(400);
    expect((await post({ date: '2027-01-04', type: 'RUN' })).statusCode).toBe(400);
    expect((await post({ date: '2027-01-04', type: 'JIU', durationMin: 0 })).statusCode).toBe(400);
  });

  it('lists by range, newest first', async () => {
    for (const date of ['2026-12-31', '2027-01-04', '2027-02-01']) await post({ date, type: 'GYM' });
    const r = await get('/training?from=2027-01-01&to=2027-01-31');
    expect(r.json().map((s: { date: string }) => s.date)).toEqual(['2027-01-04']);
    expect((await get('/training')).json().map((s: { date: string }) => s.date)).toEqual(['2027-02-01', '2027-01-04', '2026-12-31']);
  });

  it('PATCH edits, clears optional fields and 409s on a taken day/type', async () => {
    const id = (await post({ date: '2027-01-04', type: 'JIU', durationMin: 60 })).json().id;
    await post({ date: '2027-01-05', type: 'JIU' });
    const p = await app.inject({ method: 'PATCH', url: `/training/${id}`, headers: authHeader(), payload: { durationMin: null, note: 'open mat' } });
    expect(p.json()).toMatchObject({ durationMin: null, note: 'open mat' });
    const c = await app.inject({ method: 'PATCH', url: `/training/${id}`, headers: authHeader(), payload: { date: '2027-01-05' } });
    expect(c.statusCode).toBe(409);
  });

  it("another user's session is invisible and 404s", async () => {
    const other = await prisma.user.create({ data: { email: 'other@example.com', firebaseUid: 'uid-other' } });
    const { id } = await prisma.trainingSession.create({ data: { userId: other.id, date: new Date('2027-01-04'), type: 'JIU' } });
    expect((await get('/training')).json()).toEqual([]);
    expect((await app.inject({ method: 'PATCH', url: `/training/${id}`, headers: authHeader(), payload: { note: 'x' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/training/${id}`, headers: authHeader() })).statusCode).toBe(404);
    expect(await prisma.trainingSession.count()).toBe(1);
  });

  it('DELETE removes (204) then 404s', async () => {
    const id = (await post({ date: '2027-01-04', type: 'JIU' })).json().id;
    const del = () => app.inject({ method: 'DELETE', url: `/training/${id}`, headers: authHeader() });
    expect((await del()).statusCode).toBe(204);
    expect((await del()).statusCode).toBe(404);
  });

  it('summary as of a date', async () => {
    for (const [date, type] of [['2027-01-04', 'JIU'], ['2027-01-05', 'GYM'], ['2027-01-06', 'JIU'], ['2027-01-11', 'GYM']]) await post({ date, type });
    const r = await get('/training/summary?date=2027-01-12');
    expect(r.json()).toEqual({
      year: { JIU: 2, GYM: 2 }, month: { JIU: 2, GYM: 2 }, week: { JIU: 0, GYM: 1 }, target: 150, weeklyStreak: 1, bestWeeklyStreak: 1,
    });
    expect((await get('/training/summary')).statusCode).toBe(200);
  });

  it('training goals count sessions of their kind inside the goal window only', async () => {
    const goals = (await get('/goals')).json().goals;
    const jiu = goals.find((g: { kind: string }) => g.kind === 'TRAINING_JIU');
    await app.inject({ method: 'PATCH', url: `/goals/${jiu.id}`, headers: authHeader(), payload: { startDate: '2026-11-01', deadline: '2026-11-30' } });
    for (const [date, type] of [['2026-10-31', 'JIU'], ['2026-11-01', 'JIU'], ['2026-11-30', 'JIU'], ['2026-11-15', 'GYM'], ['2026-12-01', 'JIU']]) await post({ date, type });
    const after = (await get('/goals')).json().goals;
    expect(after.find((g: { kind: string }) => g.kind === 'TRAINING_JIU').current).toBe(2);
    expect(after.find((g: { kind: string }) => g.kind === 'TRAINING_GYM').current).toBe(0); // 2027 window
  });
});
