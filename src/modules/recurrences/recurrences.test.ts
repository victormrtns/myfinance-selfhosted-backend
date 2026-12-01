import { describe, it, expect, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import { env } from '../../shared/config/env.js';
import { prisma } from '../../shared/db/prisma.js';

const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);
afterEach(() => { vi.useRealTimers(); env.CRON_SECRET = undefined; });

const h = authHeader();
const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, headers: h, payload });
const json = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) => (await call(method, url, payload)).json();
const today = (d: string) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(`${d}T12:00:00Z`)); };
const account = () => json('POST', '/accounts', { name: 'Nubank' });
const rule = (accountId: string, extra: object = {}) =>
  call('POST', '/recurrences', { accountId, kind: 'EXPENSE', amount: '50', description: 'Academia', frequency: 'MONTHLY', ...extra });
const posted = async () => (await prisma.transaction.findMany({ where: { recurrenceId: { not: null } }, orderBy: { date: 'asc' } })).map((t) => t.date.toISOString().slice(0, 10));
const cron = (secret?: string) => app.inject({ method: 'GET', url: '/cron/recurrences', headers: secret ? { authorization: `Bearer ${secret}` } : {} });

describe('recurrences', () => {
  it('monthly on the 31st falls on the last day of short months; a late job posts every missed one', async () => {
    today('2027-01-15');
    const acc = await account();
    const r = await rule(acc.id, { startDate: '2027-01-31' });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ nextDate: '2027-01-31', paused: false, accountName: 'Nubank' });
    expect(await posted()).toEqual([]);
    today('2027-04-02'); // job missed February and March
    expect((await json('GET', '/transactions')).map((t: { date: string }) => t.date)).toEqual(['2027-03-31', '2027-02-28', '2027-01-31']);
    expect((await json('GET', '/recurrences'))[0].nextDate).toBe('2027-04-30');
  });

  it('weekly with an end date; a start in the past posts right away', async () => {
    today('2027-01-20');
    const acc = await account();
    await rule(acc.id, { frequency: 'WEEKLY', kind: 'INCOME', description: 'Freela', startDate: '2027-01-01', endDate: '2027-01-29' });
    expect(await posted()).toEqual(['2027-01-01', '2027-01-08', '2027-01-15']);
    today('2027-03-01');
    await call('GET', '/transactions/summary');
    expect(await posted()).toEqual(['2027-01-01', '2027-01-08', '2027-01-15', '2027-01-22', '2027-01-29']);
    expect((await json('GET', '/recurrences'))[0].nextDate).toBeNull();
  });

  it('cron: 503 without the secret, 401 on a wrong one, idempotent when run twice', async () => {
    today('2027-01-10');
    const acc = await account();
    await rule(acc.id, { startDate: '2027-01-10' });
    today('2027-03-10');
    expect((await cron('x')).statusCode).toBe(503);
    env.CRON_SECRET = 's3cret-s3cret-s3cret';
    expect((await cron('wrong')).statusCode).toBe(401);
    expect((await cron()).statusCode).toBe(401);
    expect((await cron('s3cret-s3cret-s3cret')).json()).toEqual({ posted: 2 });
    expect((await cron('s3cret-s3cret-s3cret')).json()).toEqual({ posted: 0 });
    expect(await posted()).toEqual(['2027-01-10', '2027-02-10', '2027-03-10']);
  });

  it('a card purchase rule lands on the card invoice', async () => {
    today('2027-01-05');
    const card = await json('POST', '/cards', { name: 'Visa', closingDay: 10, dueDay: 17 });
    await call('POST', '/recurrences', { cardId: card.id, kind: 'EXPENSE', amount: '39.90', description: 'Netflix', frequency: 'MONTHLY', startDate: '2027-01-05' });
    expect(await json('GET', `/transactions?cardId=${card.id}`)).toMatchObject([{ cardId: card.id, invoiceMonth: '2027-01', amount: '39.90' }]);
  });

  it('posted rows are editable without touching the rule; pause skips, resume does not backfill, delete keeps posted rows', async () => {
    today('2027-01-10');
    const acc = await account();
    const r = (await rule(acc.id, { startDate: '2027-01-10' })).json();
    const [t] = await json('GET', '/transactions');
    expect(t.recurrenceId).toBe(r.id);
    await call('PATCH', `/transactions/${t.id}`, { amount: '55' });
    expect((await json('GET', '/recurrences'))[0].amount).toBe('50.00');
    // A posted row deleted by hand does not come back.
    await call('DELETE', `/transactions/${t.id}`);
    await call('GET', '/transactions');
    expect(await posted()).toEqual([]);

    expect((await json('PATCH', `/recurrences/${r.id}`, { paused: true })).paused).toBe(true);
    today('2027-03-15');
    await call('GET', '/transactions');
    expect(await posted()).toEqual([]);
    expect(await json('PATCH', `/recurrences/${r.id}`, { paused: false, amount: '60' })).toMatchObject({ paused: false, nextDate: '2027-04-10', amount: '60.00' });
    today('2027-04-10');
    await call('GET', '/transactions');
    expect(await posted()).toEqual(['2027-04-10']);

    expect((await call('DELETE', `/recurrences/${r.id}`)).statusCode).toBe(204);
    expect(await json('GET', '/recurrences')).toEqual([]);
    expect(await json('GET', '/transactions')).toMatchObject([{ amount: '60.00', recurrenceId: null }]);
    expect((await call('DELETE', `/recurrences/${r.id}`)).statusCode).toBe(404);
  });

  it('validates account xor card and the end date', async () => {
    const acc = await account();
    expect((await call('POST', '/recurrences', { kind: 'EXPENSE', amount: '1', description: 'x', frequency: 'MONTHLY' })).statusCode).toBe(400);
    expect((await rule(acc.id, { startDate: '2027-02-01', endDate: '2027-01-01' })).statusCode).toBe(400);
  });
});
