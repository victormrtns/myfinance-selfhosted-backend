import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from './helpers.js';
import { prisma } from '../src/shared/db/prisma.js';
import { Prisma } from '../src/generated/prisma/client.js';

// Local stress/concurrency checks. Bounds are loose on purpose: they catch races, not slow laptops.
const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);

const h = authHeader();
// Rotating remoteAddress keeps the per-IP rate limit (300/min) out of the way.
let ip = 0;
const req = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, headers: h, payload, remoteAddress: `10.0.${(ip >> 8) & 255}.${ip++ & 255}` });
const spain = async () => (await req('GET', '/reserves')).json()[0];
const account = async () => (await req('POST', '/accounts', { name: 'Stress' })).json();

async function pool<T>(n: number, limit: number, fn: (i: number) => Promise<T>): Promise<T[]> {
  const out: T[] = new Array(n);
  let next = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (next < n) { const i = next++; out[i] = await fn(i); }
  }));
  return out;
}

const persistedBalance = async (reserveId: string) => {
  const moves = await prisma.reserveMove.findMany({ where: { reserveId } });
  return moves.reduce((s, m) => (m.kind === 'DEPOSIT' ? s.plus(m.amount) : s.minus(m.amount)), new Prisma.Decimal(0));
};

describe('stress', () => {
  it('50 concurrent deposits/withdrawals never leave the reserve negative', async () => {
    const { id } = await spain();
    await req('POST', `/reserves/${id}/moves`, { date: '2026-12-01', kind: 'DEPOSIT', amount: '100' });
    // 40 withdrawals of 10 against 100 + 10 deposits of 5: at most 15 withdrawals can fit.
    const res = await Promise.all(Array.from({ length: 50 }, (_, i) => req('POST', `/reserves/${id}/moves`,
      i % 5 === 0 ? { date: '2026-12-01', kind: 'DEPOSIT', amount: '5' } : { date: '2026-12-01', kind: 'WITHDRAW', amount: '10' })));
    const codes = res.map((r) => r.statusCode);
    expect(codes.filter((c) => c !== 201 && c !== 422)).toEqual([]); // no 500s from serialization failures
    expect(codes.filter((c, i) => i % 5 === 0 && c !== 201)).toEqual([]); // every deposit lands
    const balance = await persistedBalance(id);
    expect(balance.gte(0)).toBe(true);
    expect((await spain()).balance).toBe(balance.toFixed(2));
    const ok = codes.filter((c, i) => i % 5 !== 0 && c === 201).length;
    expect(balance.toFixed(2)).toBe(new Prisma.Decimal(150).minus(ok * 10).toFixed(2));
    console.log(`[stress a] withdrawals accepted=${ok}/40 rejected=${40 - ok} final balance=${balance.toFixed(2)}`);
  });

  it('concurrent RESERVE transactions and deletes keep moves and transactions 1:1', async () => {
    const acc = await account();
    const { id: reserveId } = await spain();
    const tx = (amount: string) => req('POST', '/transactions', { accountId: acc.id, kind: 'RESERVE', amount, date: '2026-12-01', reserveId, reserveKind: 'DEPOSIT' });
    const first = await Promise.all(Array.from({ length: 30 }, () => tx('10')));
    expect(first.every((r) => r.statusCode === 201)).toBe(true);
    // Delete half while creating 20 more.
    const res = await Promise.all([
      ...first.slice(0, 15).map((r) => req('DELETE', `/transactions/${r.json().id}`)),
      ...Array.from({ length: 20 }, () => tx('1')),
    ]);
    expect(res.filter((r) => r.statusCode >= 500)).toEqual([]);
    const moves = await prisma.reserveMove.findMany({ where: { reserveId }, include: { transaction: true } });
    const txs = await prisma.transaction.findMany({ where: { kind: 'RESERVE' } });
    expect(moves).toHaveLength(35);
    expect(txs).toHaveLength(35);
    expect(moves.every((m) => m.transaction)).toBe(true);
    expect(new Set(txs.map((t) => t.reserveMoveId)).size).toBe(35);
    expect((await spain()).balance).toBe('170.00');
    const accBalance = (await req('GET', '/accounts')).json()[0].balance;
    expect(accBalance).toBe('-170.00');
  });

  it('40 parallel payments on the same debt never overpay, across two invoices of the card', async () => {
    const acc = await account();
    const card = (await req('POST', '/cards', { name: 'Visa', closingDay: 10, dueDay: 17 })).json();
    await req('POST', '/transactions', { cardId: card.id, kind: 'EXPENSE', amount: '100', date: '2024-03-05', description: 'x' });
    // March owes 100 and carries it into April: both invoices show the same 100, only 10 payments of 10 can fit in total.
    const res = await Promise.all(Array.from({ length: 40 }, (_, i) => req('POST', `/cards/${card.id}/invoices/${i % 2 ? '2024-03' : '2024-04'}/payments`,
      { fromAccountId: acc.id, amount: '10', date: '2024-03-15' })));
    const codes = res.map((r) => r.statusCode);
    expect(codes.filter((c) => c !== 201 && c !== 422)).toEqual([]);
    expect(codes.filter((c) => c === 201)).toHaveLength(10);
    const paid = await prisma.transaction.aggregate({ where: { kind: 'CARD_PAYMENT', cardId: card.id }, _sum: { amount: true } });
    expect(paid._sum.amount!.toFixed(2)).toBe('100.00');
    expect((await req('GET', '/debts')).json().total).toBe('0.00');
    expect((await req('GET', '/accounts')).json()[0].balance).toBe('-100.00');

    // Undo half while paying again: every delete frees room, the debt never goes below zero.
    const ok = res.filter((r) => r.statusCode === 201).map((r) => r.json().id);
    const again = await Promise.all([
      ...ok.slice(0, 5).map((id) => req('DELETE', `/transactions/${id}`)),
      ...Array.from({ length: 20 }, () => req('POST', `/cards/${card.id}/invoices/2024-03/payments`, { fromAccountId: acc.id, amount: '10', date: '2024-03-16' })),
    ]);
    expect(again.map((r) => r.statusCode).filter((c) => c !== 201 && c !== 204 && c !== 422)).toEqual([]);
    const debt = Number((await req('GET', '/debts')).json().total);
    expect(debt).toBeGreaterThanOrEqual(0);
    expect((await req('GET', '/accounts')).json()[0].balance).toBe((debt - 100).toFixed(2)); // account and card always agree
    console.log(`[stress e] payments accepted=10/40, after undo+retry debt=${debt.toFixed(2)}`);
  });

  it('concurrent PUTs of the same weigh-in day leave one row', async () => {
    const res = await Promise.all(Array.from({ length: 30 }, (_, i) => req('PUT', '/body/weigh-ins/2026-12-01', { weightKg: 80 + i / 10 })));
    expect(res.filter((r) => r.statusCode !== 200).map((r) => r.body)).toEqual([]);
    const rows = await prisma.weighIn.findMany();
    expect(rows).toHaveLength(1);
  });

  it('throughput: 500 mixed requests with bounded concurrency', async () => {
    const acc = await account();
    const { id: reserveId } = await spain();
    const ops = [
      () => req('GET', '/transactions?month=2026-12'),
      () => req('GET', '/transactions/summary?month=2026-12'),
      () => req('GET', '/accounts'),
      () => req('POST', '/transactions', { accountId: acc.id, kind: 'EXPENSE', amount: '12.34', date: '2026-12-02', description: 'x' }),
      () => req('POST', '/transactions', { accountId: acc.id, kind: 'INCOME', amount: '50', date: '2026-12-03', description: 'y' }),
      () => req('POST', '/transactions', { accountId: acc.id, kind: 'RESERVE', amount: '1', date: '2026-12-04', reserveId, reserveKind: 'DEPOSIT' }),
      () => req('GET', '/body/summary'),
      () => req('PUT', '/body/weigh-ins/2026-12-05', { weightKg: 81 }),
    ];
    const t0 = performance.now();
    const results = await pool(500, 20, async (i) => {
      const s = performance.now();
      const r = await ops[i % ops.length]();
      return { ms: performance.now() - s, code: r.statusCode };
    });
    const total = performance.now() - t0;
    const ms = results.map((r) => r.ms).sort((a, b) => a - b);
    const pct = (p: number) => ms[Math.min(ms.length - 1, Math.floor(ms.length * p))];
    console.log(`[stress d] 500 req @20 concurrent: total=${total.toFixed(0)}ms rps=${(500 / (total / 1000)).toFixed(0)} p50=${pct(0.5).toFixed(1)}ms p95=${pct(0.95).toFixed(1)}ms max=${ms.at(-1)!.toFixed(1)}ms`);
    expect(results.filter((r) => r.code >= 400)).toEqual([]);
    expect(pct(0.95)).toBeLessThan(5000);
    // Consistency after the burst: 63 or so RESERVE deposits of 1 each.
    const reserved = results.filter((_, i) => i % ops.length === 5).length;
    expect((await spain()).balance).toBe(`${reserved}.00`);
  }, 60_000);
});
