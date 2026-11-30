import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';

const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);

const search = (q: string) =>
  app.inject({ method: 'GET', url: `/diet/foods?q=${encodeURIComponent(q)}`, headers: authHeader() });

describe('foods', () => {
  it('finds TACO foods ignoring accents, word order and case', async () => {
    const names = (await search('PAO frances')).json().map((f: { name: string }) => f.name);
    expect(names).toContain('Pão, trigo, francês');
    const egg = (await search('ovo cozido')).json().find((f: { name: string }) => f.name.startsWith('Ovo, de galinha, inteiro, cozido'));
    expect(egg).toMatchObject({ unitName: 'ovo', unitGrams: 50, source: 'TACO' });
  });

  it('creates, edits and deletes a custom food', async () => {
    const created = await app.inject({ method: 'POST', url: '/diet/foods', headers: authHeader(),
      payload: { name: 'Whey Max Titanium', kcal100g: 400, protein100g: 80, carbs100g: 8, fat100g: 6, unitName: 'scoop', unitGrams: 30 } });
    expect(created.statusCode).toBe(201);
    const id = created.json().id;
    expect((await search('whey')).json()[0]).toMatchObject({ id, source: 'CUSTOM' });
    const patched = await app.inject({ method: 'PATCH', url: `/diet/foods/${id}`, headers: authHeader(), payload: { kcal100g: 390 } });
    expect(patched.json().kcal100g).toBe(390);
    expect((await app.inject({ method: 'DELETE', url: `/diet/foods/${id}`, headers: authHeader() })).statusCode).toBe(204);
  });

  it('TACO foods cannot be edited', async () => {
    const taco = (await search('arroz tipo 1 cozido')).json()[0];
    const r = await app.inject({ method: 'PATCH', url: `/diet/foods/${taco.id}`, headers: authHeader(), payload: { kcal100g: 1 } });
    expect(r.statusCode).toBe(404);
  });

  it('empty query returns a short list', async () => {
    const r = await search('');
    expect(r.statusCode).toBe(200);
    expect(r.json().length).toBeLessThanOrEqual(20);
  });
});
