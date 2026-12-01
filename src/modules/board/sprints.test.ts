import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb, botHeader } from '../../../test/helpers.js';

const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);

const h = authHeader();
const sprint = async (number: number) => (await app.inject({ method: 'POST', url: '/board/sprints', headers: h,
  payload: { number, name: `Sprint ${number}`, startDate: '2026-12-08', endDate: '2026-12-14' } })).json();
const act = (id: string, action: 'start' | 'close', headers = h) => app.inject({ method: 'POST', url: `/board/sprints/${id}/${action}`, headers });
const task = async (payload: object) => (await app.inject({ method: 'POST', url: '/board/tasks', headers: h,
  payload: { title: 'T', epic: 'Metas', priority: 'ALTA', ...payload } })).json();

describe('sprints', () => {
  it('starts a planned sprint; only one can be active', async () => {
    const s1 = await sprint(1);
    const s2 = await sprint(2);
    const r = await act(s1.id, 'start');
    expect(r.statusCode).toBe(200);
    expect(r.json().status).toBe('ACTIVE');
    const again = await act(s2.id, 'start');
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('SPRINT_ALREADY_ACTIVE');
    expect((await act(s1.id, 'start')).json().error.code).toBe('SPRINT_NOT_PLANNED');
  });

  it('closes the active sprint and sends unfinished tasks back to the backlog', async () => {
    const s = await sprint(1);
    await act(s.id, 'start');
    await task({ sprintId: s.id, status: 'DONE', difficulty: 'DIFICIL' });
    await task({ sprintId: s.id, status: 'DONE', difficulty: 'FACIL' });
    const open = await task({ sprintId: s.id, status: 'DOING', difficulty: 'MEDIO' });
    const r = await act(s.id, 'close');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ status: 'DONE', carriedOver: 1 });
    const t = (await app.inject({ method: 'GET', url: `/board/tasks/${open.id}`, headers: h })).json();
    expect(t).toMatchObject({ status: 'BACKLOG', sprintId: null });
    expect((await act(s.id, 'close')).json().error.code).toBe('SPRINT_NOT_ACTIVE');
  });

  it('close keeps REVIEW cards on the sprint and reports them', async () => {
    const s = await sprint(1);
    await act(s.id, 'start');
    const review = await task({ sprintId: s.id, status: 'REVIEW', difficulty: 'MEDIO' });
    await task({ sprintId: s.id, status: 'TODO', difficulty: 'FACIL' });
    await task({ sprintId: s.id, status: 'DOING', difficulty: 'FACIL' });
    expect((await act(s.id, 'close')).json()).toMatchObject({ status: 'DONE', carriedOver: 2, inReview: 1 });
    expect((await app.inject({ method: 'GET', url: `/board/tasks/${review.id}`, headers: h })).json()).toMatchObject({ status: 'REVIEW', sprintId: s.id });
  });

  it('history lists closed sprints with delivered tasks by difficulty', async () => {
    const s1 = await sprint(1);
    await act(s1.id, 'start');
    await task({ sprintId: s1.id, status: 'DONE', difficulty: 'DIFICIL', title: 'Motor' });
    await task({ sprintId: s1.id, status: 'DONE', difficulty: 'FACIL' });
    await task({ sprintId: s1.id, status: 'TODO', difficulty: 'MEDIO' });
    await act(s1.id, 'close');
    await sprint(2); // planned: not in history
    const r = (await app.inject({ method: 'GET', url: '/board/history', headers: h })).json();
    expect(r).toHaveLength(1);
    expect(r[0].sprint.number).toBe(1);
    expect(r[0].delivered).toEqual({ FACIL: 1, MEDIO: 0, DIFICIL: 1, total: 2 });
    expect(r[0].tasks.map((t: { title: string }) => t.title)).toContain('Motor');
  });

  it('the bot reads history but cannot start or close', async () => {
    const t = await app.inject({ method: 'POST', url: '/board/tokens', headers: h, payload: { label: 'claude' } });
    const bot = botHeader(t.json().token);
    const s = await sprint(1);
    expect((await act(s.id, 'start', bot)).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/board/history', headers: bot })).statusCode).toBe(200);
  });

  it('PATCH renames and redates a sprint (the bot may too)', async () => {
    const t = await app.inject({ method: 'POST', url: '/board/tokens', headers: h, payload: { label: 'claude' } });
    const s = await sprint(3);
    const patch = (payload: object, headers = h) => app.inject({ method: 'PATCH', url: `/board/sprints/${s.id}`, headers, payload });
    const r = await patch({ name: 'Sprint 3 — Contas', goal: 'Movimentações', endDate: '2026-12-21' }, botHeader(t.json().token));
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ number: 3, name: 'Sprint 3 — Contas', goal: 'Movimentações', startDate: '2026-12-08', endDate: '2026-12-21', status: 'PLANNED' });
    expect((await patch({ startDate: '2026-12-22' })).statusCode).toBe(400); // after the stored endDate
    expect((await patch({ name: '' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: '/board/sprints/00000000-0000-4000-8000-000000000000', headers: h, payload: { name: 'x' } })).statusCode).toBe(404);
  });

  it('404 for an unknown sprint', async () => {
    expect((await act('00000000-0000-4000-8000-000000000000', 'start')).statusCode).toBe(404);
  });
});
