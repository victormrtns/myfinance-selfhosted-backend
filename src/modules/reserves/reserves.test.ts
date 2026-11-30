import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import { todayLocal } from '../../shared/dates.js';

const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);

const h = authHeader();
const spain = async () => (await app.inject({ method: 'GET', url: '/reserves', headers: h })).json()[0];
const move = (id: string, payload: object) => app.inject({ method: 'POST', url: `/reserves/${id}/moves`, headers: h, payload });

describe('reserves', () => {
  it('starts with the Spain reserve linked to the Spain goal', async () => {
    const r = await spain();
    const goals = (await app.inject({ method: 'GET', url: '/goals', headers: h })).json().goals;
    expect(r).toMatchObject({ name: 'Reserva Espanha', currency: 'BRL', balance: '0.00' });
    expect(r.goalId).toBe(goals.find((g: { kind: string }) => g.kind === 'SPAIN_RESERVE').id);
  });

  it('deposits and withdrawals change the balance; money is a string', async () => {
    const { id } = await spain();
    const d = await move(id, { date: '2026-12-01', kind: 'DEPOSIT', amount: '1000.50', note: '13º' });
    expect(d.statusCode).toBe(201);
    expect(d.json()).toMatchObject({ kind: 'DEPOSIT', amount: '1000.50', note: '13º', date: '2026-12-01' });
    await move(id, { date: '2026-12-02', kind: 'WITHDRAW', amount: '200' });
    expect((await spain()).balance).toBe('800.50');
    const list = (await app.inject({ method: 'GET', url: `/reserves/${id}/moves`, headers: h })).json();
    expect(list.map((m: { amount: string }) => m.amount)).toEqual(['200.00', '1000.50']);
  });

  it('rejects a withdrawal larger than the balance', async () => {
    const { id } = await spain();
    await move(id, { date: '2026-12-01', kind: 'DEPOSIT', amount: '100' });
    const r = await move(id, { date: '2026-12-02', kind: 'WITHDRAW', amount: '100.01' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('INSUFFICIENT_BALANCE');
    expect((await spain()).balance).toBe('100.00');
  });

  it('feeds the Spain goal', async () => {
    const { id } = await spain();
    await move(id, { date: todayLocal(), kind: 'DEPOSIT', amount: '8000' });
    const goals = (await app.inject({ method: 'GET', url: '/goals', headers: h })).json().goals;
    expect(goals.find((g: { kind: string }) => g.kind === 'SPAIN_RESERVE').current).toBe(8000);
  });

  it('cannot delete a deposit that a withdrawal depends on', async () => {
    const { id } = await spain();
    const dep = (await move(id, { date: '2026-12-01', kind: 'DEPOSIT', amount: '500' })).json();
    const wd = (await move(id, { date: '2026-12-02', kind: 'WITHDRAW', amount: '300' })).json();
    const r = await app.inject({ method: 'DELETE', url: `/reserves/${id}/moves/${dep.id}`, headers: h });
    expect(r.statusCode).toBe(409);
    expect((await app.inject({ method: 'DELETE', url: `/reserves/${id}/moves/${wd.id}`, headers: h })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/reserves/${id}/moves/${dep.id}`, headers: h })).statusCode).toBe(204);
    expect((await spain()).balance).toBe('0.00');
  });

  it('validates input and unknown reserves', async () => {
    const { id } = await spain();
    for (const amount of ['0', '12,50', '1.234', '-5', 10]) {
      expect((await move(id, { date: '2026-12-01', kind: 'DEPOSIT', amount })).statusCode).toBe(400);
    }
    expect((await move(id, { date: '2026-12-01', kind: 'FX_BUY', amount: '10' })).statusCode).toBe(400);
    expect((await move('00000000-0000-4000-8000-000000000000', { date: '2026-12-01', kind: 'DEPOSIT', amount: '10' })).statusCode).toBe(404);
  });
});
