import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb, botHeader } from '../../../test/helpers.js';

const app = await buildTestApp();
afterAll(() => app.close());

let bot: Record<string, string>;
beforeEach(async () => {
  await resetDb();
  const t = await app.inject({ method: 'POST', url: '/board/tokens', headers: authHeader(), payload: { label: 'claude' } });
  bot = botHeader(t.json().token);
});

const newTask = (headers: Record<string, string>) => app.inject({ method: 'POST', url: '/board/tasks', headers,
  payload: { title: 'Registro por refeição', epic: 'Dieta', difficulty: 'DIFICIL', priority: 'CRITICA',
    acceptance: [{ text: 'Refeições', done: false }] } });

describe('board', () => {
  it('token is shown once with the bot prefix', async () => {
    const list = (await app.inject({ method: 'GET', url: '/board/tokens', headers: authHeader() })).json();
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty('token');
    expect(list[0]).not.toHaveProperty('hash');
  });

  it('bot creates, moves to REVIEW and comments', async () => {
    const id = (await newTask(bot)).json().id;
    const moved = await app.inject({ method: 'PATCH', url: `/board/tasks/${id}`, headers: bot, payload: { status: 'REVIEW' } });
    expect(moved.json().status).toBe('REVIEW');
    const c = await app.inject({ method: 'POST', url: `/board/tasks/${id}/comments`, headers: bot, payload: { body: 'Pronto para revisão' } });
    expect(c.json().author).toBe('CLAUDE');
    const detail = (await app.inject({ method: 'GET', url: `/board/tasks/${id}`, headers: authHeader() })).json();
    expect(detail.comments).toHaveLength(1);
    expect(detail.commentCount).toBe(1);
  });

  it('only the user can move to DONE or delete', async () => {
    const id = (await newTask(bot)).json().id;
    const r = await app.inject({ method: 'PATCH', url: `/board/tasks/${id}`, headers: bot, payload: { status: 'DONE' } });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.code).toBe('BOT_CANNOT_FINISH');
    expect((await app.inject({ method: 'DELETE', url: `/board/tasks/${id}`, headers: bot })).statusCode).toBe(403);
    const created = await app.inject({ method: 'POST', url: '/board/tasks', headers: bot,
      payload: { title: 't', epic: 'e', difficulty: 'FACIL', priority: 'BAIXA', status: 'DONE' } });
    expect(created.statusCode).toBe(403);
    const ok = await app.inject({ method: 'PATCH', url: `/board/tasks/${id}`, headers: authHeader(), payload: { status: 'DONE' } });
    expect(ok.json().status).toBe('DONE');
  });

  it('bot cannot manage tokens', async () => {
    expect((await app.inject({ method: 'GET', url: '/board/tokens', headers: bot })).statusCode).toBe(403);
  });

  it('revoked token stops working', async () => {
    const id = (await app.inject({ method: 'GET', url: '/board/tokens', headers: authHeader() })).json()[0].id;
    await app.inject({ method: 'DELETE', url: `/board/tokens/${id}`, headers: authHeader() });
    expect((await app.inject({ method: 'GET', url: '/board/tasks', headers: bot })).statusCode).toBe(401);
  });

  it('sprints and filtering by sprint', async () => {
    const s = (await app.inject({ method: 'POST', url: '/board/sprints', headers: authHeader(),
      payload: { number: 1, name: 'App no ar', startDate: '2026-12-01', endDate: '2026-12-07' } })).json();
    const id = (await newTask(authHeader())).json().id;
    await app.inject({ method: 'PATCH', url: `/board/tasks/${id}`, headers: authHeader(), payload: { sprintId: s.id, status: 'TODO' } });
    const list = (await app.inject({ method: 'GET', url: `/board/tasks?sprintId=${s.id}`, headers: bot })).json();
    expect(list.map((t: { id: string }) => t.id)).toEqual([id]);
  });

  it('sprint dates must be real and ordered', async () => {
    const post = (startDate: string, endDate: string) => app.inject({ method: 'POST', url: '/board/sprints', headers: authHeader(),
      payload: { number: 9, name: 'x', startDate, endDate } });
    expect((await post('2026-02-31', '2026-03-10')).statusCode).toBe(400);
    expect((await post('2026-12-10', '2026-12-01')).statusCode).toBe(400);
  });

  it('duplicate sprint number is 409, unknown sprintId is 400', async () => {
    const sp = { number: 3, name: 's', startDate: '2026-12-01', endDate: '2026-12-07' };
    await app.inject({ method: 'POST', url: '/board/sprints', headers: authHeader(), payload: sp });
    expect((await app.inject({ method: 'POST', url: '/board/sprints', headers: authHeader(), payload: sp })).statusCode).toBe(409);
    const r = await app.inject({ method: 'POST', url: '/board/tasks', headers: authHeader(),
      payload: { title: 't', epic: 'e', difficulty: 'FACIL', priority: 'BAIXA', sprintId: '00000000-0000-4000-8000-000000000000' } });
    expect(r.statusCode).toBe(400);
  });
});
