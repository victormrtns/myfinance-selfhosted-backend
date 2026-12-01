import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildTestApp, authHeader, resetDb } from './helpers.js';
import { prisma } from '../src/shared/db/prisma.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { setQuoteFetcher } from '../src/modules/quotes/quotes.service.js';
import { env } from '../src/shared/config/env.js';

// Local stress/concurrency checks. Bounds are loose on purpose: they catch races, not slow laptops.
const app = await buildTestApp();
afterAll(() => { setQuoteFetcher(); return app.close(); });
// No network in stress runs: euro buys value the goal at a fixed quote.
setQuoteFetcher({ latest: async (pairs) => Object.fromEntries(pairs.map((p) => [p, p === 'EUR-BRL' ? 6.2 : 600000])), daily: async () => [] });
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
  return moves.reduce((s, m) => (m.kind === 'WITHDRAW' ? s.minus(m.amount) : s.plus(m.amount)), new Prisma.Decimal(0));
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

  it('parallel payments on ONE invoice never exceed its amount due (uneven amounts)', async () => {
    const acc = await account();
    const card = (await req('POST', '/cards', { name: 'Master', closingDay: 5, dueDay: 12, initialDebt: '0' })).json();
    await req('POST', '/transactions', { cardId: card.id, kind: 'EXPENSE', amount: '123.45', date: '2024-05-03', description: 'x' });
    const res = await Promise.all(Array.from({ length: 30 }, (_, i) => req('POST', `/cards/${card.id}/invoices/2024-05/payments`,
      { fromAccountId: acc.id, amount: i % 3 ? '7.77' : '13.01', date: '2024-05-10' })));
    const codes = res.map((r) => r.statusCode);
    expect(codes.filter((c) => c !== 201 && c !== 422)).toEqual([]);
    const inv = (await req('GET', `/cards/${card.id}/invoices/2024-05`)).json();
    const paid = new Prisma.Decimal(inv.payments);
    expect(paid.lte('123.45')).toBe(true);
    expect(new Prisma.Decimal(inv.amountDue).toFixed(2)).toBe(new Prisma.Decimal('123.45').minus(paid).toFixed(2));
    // Whatever is left is smaller than the smallest attempted payment: nothing that fits was wrongly refused.
    expect(new Prisma.Decimal(inv.amountDue).lt('7.77')).toBe(true);
    console.log(`[stress f] one invoice due=123.45: accepted=${codes.filter((c) => c === 201).length}/30 paid=${inv.payments} left=${inv.amountDue}`);
  });

  it('parallel purchases + payment deletes + new payments keep debt = initial + purchases − payments', async () => {
    const acc = await account();
    const card = (await req('POST', '/cards', { name: 'Elo', closingDay: 5, dueDay: 12, initialDebt: '500' })).json();
    const month = (await req('GET', `/cards/${card.id}/invoices`)).json().at(-1).month;
    const pay = (amount: string) => req('POST', `/cards/${card.id}/invoices/${month}/payments`, { fromAccountId: acc.id, amount, date: '2026-12-01' });
    const first = await Promise.all(Array.from({ length: 10 }, () => pay('20')));
    expect(first.every((r) => r.statusCode === 201)).toBe(true);
    const res = await Promise.all([
      ...first.slice(0, 6).map((r) => req('DELETE', `/transactions/${r.json().id}`)),
      ...Array.from({ length: 30 }, (_, i) => req('POST', '/transactions', { cardId: card.id, kind: 'EXPENSE', amount: '3.33', date: `2026-11-${String(10 + (i % 15)).padStart(2, '0')}`, description: `c${i}` })),
      ...Array.from({ length: 15 }, () => pay('25')),
    ]);
    expect(res.map((r) => r.statusCode).filter((c) => c !== 201 && c !== 204 && c !== 422)).toEqual([]);
    const sum = async (where: object) => (await prisma.transaction.aggregate({ where, _sum: { amount: true } }))._sum.amount ?? new Prisma.Decimal(0);
    const purchases = await sum({ accountId: card.id, kind: 'EXPENSE' });
    const payments = await sum({ cardId: card.id, kind: 'CARD_PAYMENT' });
    const expected = new Prisma.Decimal(500).plus(purchases).minus(payments);
    const c = (await req('GET', '/cards')).json()[0];
    expect(purchases.toFixed(2)).toBe('99.90');
    expect(c.currentDebt).toBe(expected.toFixed(2));
    expect((await req('GET', '/debts')).json().total).toBe(expected.toFixed(2));
    expect(expected.gte(0)).toBe(true);
    expect((await req('GET', '/accounts')).json()[0].balance).toBe(new Prisma.Decimal(0).minus(payments).toFixed(2));
    console.log(`[stress g] purchases=${purchases.toFixed(2)} payments=${payments.toFixed(2)} debt=${c.currentDebt} (500 + purchases − payments)`);
  });

  it('parallel BTC buys with and without price give the exact paidBrl', async () => {
    const res = await Promise.all(Array.from({ length: 30 }, (_, i) =>
      req('POST', '/btc/entries', i % 3 === 0 ? { date: '2026-11-01', sats: 1000 } : { date: '2026-11-01', sats: 1000, brlPaid: '10.10' })));
    expect(res.every((r) => r.statusCode === 201)).toBe(true);
    expect(await req('GET', '/btc/summary').then((r) => r.json())).toMatchObject({ totalSats: 30_000, paidBrl: '202.00', avgPriceBrl: '1010000.00' });
  });

  it('parallel BTC entries and deletes never leave the sats total negative', async () => {
    const seed = await Promise.all(Array.from({ length: 10 }, () => req('POST', '/btc/entries', { date: '2026-11-01', sats: 100 })));
    expect(seed.every((r) => r.statusCode === 201)).toBe(true);
    // 1000 sats; 30 sales of 60, 10 buys of 20 and 10 deletes of the 100-sat buys race each other (interleaved).
    const ops = Array.from({ length: 50 }, (_, i) => (i % 5 === 1 ? 'buy' : i % 5 === 3 ? 'del' : 'sell'));
    let d = 0;
    const res = await Promise.all(ops.map((op) => (op === 'del' ? req('DELETE', `/btc/entries/${seed[d++].json().id}`)
      : req('POST', '/btc/entries', { date: '2026-11-02', sats: op === 'buy' ? 20 : -60 }))));
    const codes = res.map((r) => r.statusCode);
    const n = (op: string, code: number) => codes.filter((c, i) => ops[i] === op && c === code).length;
    expect(codes.filter((c) => c !== 201 && c !== 204 && c !== 422)).toEqual([]);
    expect(n('buy', 201)).toBe(10);
    const total = Number((await prisma.btcEntry.aggregate({ _sum: { sats: true } }))._sum.sats ?? 0n);
    expect(total).toBeGreaterThanOrEqual(0);
    expect((await req('GET', '/btc/summary')).json().totalSats).toBe(total);
    expect(total).toBe(1200 - n('sell', 201) * 60 - n('del', 204) * 100);
    console.log(`[stress h] sales accepted=${n('sell', 201)}/30 deletes accepted=${n('del', 204)}/10 buys=10/10 final sats=${total}`);
  });

  it('concurrent PUTs of the same weigh-in day leave one row', async () => {
    const res = await Promise.all(Array.from({ length: 30 }, (_, i) => req('PUT', '/body/weigh-ins/2026-12-01', { weightKg: 80 + i / 10 })));
    expect(res.filter((r) => r.statusCode !== 200).map((r) => r.body)).toEqual([]);
    const rows = await prisma.weighIn.findMany();
    expect(rows).toHaveLength(1);
  });

  it('30 parallel POSTs of the same training day/type leave one row and no 500', async () => {
    const res = await Promise.all(Array.from({ length: 30 }, (_, i) => req('POST', '/training', { date: '2027-01-04', type: 'JIU', durationMin: 60 + i })));
    expect(res.filter((r) => r.statusCode !== 200 && r.statusCode !== 201).map((r) => r.body)).toEqual([]);
    expect(res.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(await prisma.trainingSession.count()).toBe(1);
  });

  it('euro buys from the BRL reserve racing BRL withdrawals never leave it negative; deletes keep FX_BUY↔WITHDRAW 1:1', async () => {
    const { id: brlId } = await spain();
    const eurId = (await req('POST', '/reserves/eur')).json().id;
    await req('POST', `/reserves/${brlId}/moves`, { date: '2026-12-01', kind: 'DEPOSIT', amount: '1800' });
    // 25 buys of R$ 60 and 25 withdrawals of R$ 40 (interleaved) = R$ 2500 against R$ 1800: not all can fit.
    const res = await Promise.all(Array.from({ length: 50 }, (_, i) => (i % 2
      ? req('POST', `/reserves/${brlId}/moves`, { date: '2026-12-02', kind: 'WITHDRAW', amount: '40' })
      : req('POST', `/reserves/${eurId}/fx-buy`, { date: '2026-12-02', eurAmount: '10', brlAmount: '60', source: 'BRL_RESERVE', fromReserveId: brlId }))));
    const codes = res.map((r) => r.statusCode);
    expect(codes.filter((c) => c !== 201 && c !== 422)).toEqual([]);
    const buys = res.filter((r, i) => i % 2 === 0 && r.statusCode === 201).map((r) => r.json());
    const wds = codes.filter((c, i) => i % 2 === 1 && c === 201).length;
    const balance = await persistedBalance(brlId);
    expect(balance.gte(0)).toBe(true);
    expect(buys.length).toBeGreaterThan(0);
    expect(codes).toContain(422);
    expect(balance.toFixed(2)).toBe(new Prisma.Decimal(1800).minus(buys.length * 60).minus(wds * 40).toFixed(2));
    expect((await persistedBalance(eurId)).toFixed(2)).toBe(new Prisma.Decimal(buys.length * 10).toFixed(2));

    const pairs = async () => {
      const fx = await prisma.reserveMove.findMany({ where: { reserveId: eurId, kind: 'FX_BUY' } });
      const paired = await prisma.reserveMove.findMany({ where: { reserveId: brlId, pairedBy: { isNot: null } } });
      expect(fx.every((m) => m.pairedMoveId && paired.some((w) => w.id === m.pairedMoveId))).toBe(true);
      expect(paired).toHaveLength(fx.length);
      expect(await prisma.reserveMove.count({ where: { reserveId: brlId, note: 'Compra de euro' } })).toBe(fx.length);
      return fx.length;
    };
    expect(await pairs()).toBe(buys.length);
    // Each buy deleted twice in parallel, its WITHDRAW attacked directly too, while new buys keep coming.
    const half = buys.slice(0, Math.ceil(buys.length / 2));
    const del = await Promise.all([
      ...half.flatMap((b) => [
        req('DELETE', `/reserves/${eurId}/moves/${b.id}`), req('DELETE', `/reserves/${eurId}/moves/${b.id}`),
        req('DELETE', `/reserves/${brlId}/moves/${b.pairedMoveId}`),
      ]),
      ...Array.from({ length: 5 }, () => req('POST', `/reserves/${eurId}/fx-buy`, { date: '2026-12-03', eurAmount: '1', brlAmount: '6', source: 'BRL_RESERVE', fromReserveId: brlId })),
    ]);
    const dc = del.map((r) => r.statusCode);
    expect(dc.filter((c) => ![201, 204, 404, 409, 422].includes(c))).toEqual([]);
    expect(dc.filter((c) => c === 204).length).toBe(half.length); // exactly one delete per buy wins
    const left = await pairs();
    expect(left).toBe(buys.length - half.length + dc.filter((c) => c === 201).length);
    expect((await persistedBalance(brlId)).gte(0)).toBe(true);
    console.log(`[stress i] buys=${buys.length}/25 withdrawals=${wds}/25 deleted=${half.length} pairs left=${left}`);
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

  it('20 parallel achievement evaluations store exactly one row per medal and never 500', async () => {
    const { id } = await spain();
    await req('POST', `/reserves/${id}/moves`, { date: '2026-12-01', kind: 'DEPOSIT', amount: '10000' });
    await req('POST', '/btc/entries', { date: '2026-12-01', sats: 100_000 });
    await prisma.achievement.deleteMany(); // every evaluation below starts from an empty shelf
    // GETs evaluate on their own; the writes evaluate through the onSend hook (coalesced per user).
    const res = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      i % 4 === 0 ? req('POST', '/btc/entries', { date: '2026-12-02', sats: 1 }) : req('GET', i % 4 === 1 ? '/achievements/unseen' : '/achievements')));
    expect(res.map((r) => r.statusCode).filter((c) => c >= 400)).toEqual([]);
    const rows = await prisma.achievement.findMany();
    const expected = ['aporte-em-dia', 'bitcoin-cem-mil-sats', 'bitcoin-primeiro-sat', 'espanha-dez-mil', 'espanha-primeiro-tijolo', 'especiais-bem-vindo']; // the 10k deposit is also the month's minimum contribution (A-04)
    expect(rows.map((r) => r.code).sort()).toEqual(expected);
    // Every reader saw the same single unlock per medal.
    const final = (await req('GET', '/achievements')).json().filter((m: { unlockedAt: string | null }) => m.unlockedAt);
    expect(final.map((m: { code: string }) => m.code).sort()).toEqual(expected);
    for (const r of rows) expect(final.find((m: { code: string }) => m.code === r.code).unlockedAt).toBe(r.unlockedAt.toISOString());
  });

  it('parallel transfers both ways between two accounts keep the sum of balances constant', async () => {
    const a = (await req('POST', '/accounts', { name: 'A', initialBalance: '1000' })).json();
    const b = (await req('POST', '/accounts', { name: 'B', initialBalance: '500' })).json();
    const res = await pool(60, 20, (i) => req('POST', '/transactions', {
      kind: 'TRANSFER', amount: `${(i % 7) + 1}.25`, date: '2026-12-01', ...(i % 2 ? { accountId: a.id, toAccountId: b.id } : { accountId: b.id, toAccountId: a.id }),
    }));
    expect(res.map((r) => r.statusCode).filter((c) => c !== 201)).toEqual([]);
    // Delete a third of them concurrently with a fresh batch.
    await pool(30, 15, (i) => (i % 2 ? req('DELETE', `/transactions/${res[i * 2].json().id}`)
      : req('POST', '/transactions', { kind: 'TRANSFER', amount: '3.33', date: '2026-12-02', accountId: a.id, toAccountId: b.id })));
    const list = (await req('GET', '/accounts')).json() as { id: string; balance: string }[];
    const bal = (id: string) => new Prisma.Decimal(list.find((x) => x.id === id)!.balance);
    expect(bal(a.id).plus(bal(b.id)).toFixed(2)).toBe('1500.00');
    const rows = await prisma.transaction.findMany({ where: { kind: 'TRANSFER' } });
    const intoA = rows.reduce((s, t) => (t.toAccountId === a.id ? s.plus(t.amount) : s.minus(t.amount)), new Prisma.Decimal(1000));
    expect(bal(a.id).toFixed(2)).toBe(intoA.toFixed(2));
  });

  it('concurrent budget PUTs on one month leave exactly one complete version', async () => {
    const cats = (await req('GET', '/categories?kind=EXPENSE')).json() as { id: string }[];
    const res = await pool(20, 20, (i) => req('PUT', '/budget/2026-12', {
      limit: `${1000 + i}`, lines: cats.slice(0, (i % cats.length) + 1).map((c) => ({ categoryId: c.id, amount: `${i + 1}` })),
    }));
    expect(res.map((r) => r.statusCode).filter((c) => c !== 200)).toEqual([]);
    const [month] = await prisma.budgetMonth.findMany();
    const lines = await prisma.budgetLine.findMany();
    const i = Number(month.limit) - 1000; // the last writer wins whole: its cap and all of its lines, nothing mixed
    expect(lines).toHaveLength((i % cats.length) + 1);
    expect(lines.every((l) => l.amount.toFixed(0) === `${i + 1}`)).toBe(true);
  });

  it('20 parallel recurrence jobs (cron + app opens) post exactly one transaction per due date', async () => {
    const acc = await account();
    const { userId } = await prisma.account.findUniqueOrThrow({ where: { id: acc.id } });
    const rules = await Promise.all(['MONTHLY', 'WEEKLY'].map((frequency) => prisma.recurrence.create({
      data: { userId, accountId: acc.id, kind: 'EXPENSE', amount: '10', description: frequency, frequency: frequency as 'MONTHLY' | 'WEEKLY', startDate: new Date('2026-06-01'), nextDate: new Date('2026-06-01') },
    })));
    env.CRON_SECRET = 'stress-secret';
    const res = await pool(20, 20, (i) => (i % 2 ? req('GET', '/transactions')
      : app.inject({ method: 'GET', url: '/cron/recurrences', headers: { authorization: 'Bearer stress-secret' }, remoteAddress: `10.9.0.${i}` })));
    env.CRON_SECRET = undefined;
    expect(res.map((r) => r.statusCode).filter((c) => c !== 200)).toEqual([]);
    for (const r of rules) {
      const dates = (await prisma.transaction.findMany({ where: { recurrenceId: r.id } })).map((t) => t.recurrenceDate!.toISOString());
      expect(dates.length).toBeGreaterThan(r.frequency === 'MONTHLY' ? 5 : 25);
      expect(new Set(dates).size).toBe(dates.length);
    }
    const posted = res.filter((_, i) => i % 2 === 0).reduce((s, r) => s + r.json().posted, 0);
    console.log(`[stress recurrences] cron posted=${posted} total=${await prisma.transaction.count({ where: { recurrenceId: { not: null } } })}`);
  });
});
