import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import { prisma } from '../../shared/db/prisma.js';
import { addDays, monthKey, toDbDate, todayLocal, weekStart } from '../../shared/dates.js';
import { setQuoteFetcher, type QuoteFetcher } from '../quotes/quotes.service.js';
import { BASE, CATALOG } from './catalog.js';
import * as svc from './achievements.service.js';

const app = await buildTestApp();
let eurBid: number | null = 6.2;
const fetcher: QuoteFetcher = {
  latest: async (pairs) => (eurBid === null ? Promise.reject(new Error('down')) : Object.fromEntries(pairs.map((p) => [p, p === 'EUR-BRL' ? eurBid : 600000]))),
  daily: async () => [],
};
afterAll(() => { setQuoteFetcher(); return app.close(); });
beforeEach(async () => { await resetDb(); eurBid = 6.2; setQuoteFetcher(fetcher); vi.restoreAllMocks(); });

const h = authHeader();
const T = todayLocal();
const send = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, headers: h, payload });
const get = async (url: string) => (await send('GET', url)).json();
const post = (url: string, payload?: object) => send('POST', url, payload);
type Medal = {
  code: string; name: string; rule: string; glyph: string; unlockedAt: string | null; seenAt: string | null;
  progress: { current: number; target: number } | null; available: boolean; count: number; repeatable: boolean; secret: boolean;
};
const shelf = async (): Promise<Record<string, Medal>> => Object.fromEntries((await get('/achievements')).map((m: Medal) => [m.code, m]));
/** What is stored, without going through GET /achievements (which evaluates too). "Bem-vindo" comes with the seeded goals: left out. */
const storedAll = async () => (await prisma.achievement.findMany({ where: { code: { not: 'especiais-bem-vindo' } } })).map((r) => r.code).sort();
/** Only the original 54: these tests pin their behaviour, whatever the A-04 medals do around them. */
const original = new Set(BASE.map((m) => m.code));
const stored = async () => (await storedAll()).filter((c) => original.has(c));
const awards = async (code: string) => (await prisma.achievementAward.findMany({ where: { code }, orderBy: { period: 'asc' } })).map((r) => r.period);
const THIS_MONTH = monthKey(T);
/** Last day of the month `n` months back. */
const monthEnd = (n: number) => { let d = T; for (let i = 0; i < n; i++) d = addDays(`${monthKey(d)}-01`, -1); return d; };
const brl = async () => (await get('/reserves')).find((r: { currency: string }) => r.currency === 'BRL');
const deposit = (id: string, amount: string, date = T) => post(`/reserves/${id}/moves`, { date, kind: 'DEPOSIT', amount });
const goalOf = async (kind: string) => (await get('/goals')).goals.find((g: { kind: string }) => g.kind === kind);
const userId = async () => (await prisma.user.findFirstOrThrow()).id;

describe('GET /achievements', () => {
  it('lists every medal in catalog order; a new user only has "Bem-vindo", and every medal is available', async () => {
    const res = await send('GET', '/achievements');
    expect(res.statusCode).toBe(200);
    const list = res.json();
    expect(list.map((m: Medal) => m.code)).toEqual(CATALOG.map((m) => m.code));
    expect(list).toHaveLength(89);
    // The original fields in their order; `count`, `repeatable` and `secret` only add to them.
    expect(Object.keys(list[0])).toEqual(['code', 'group', 'tier', 'glyph', 'name', 'rule', 'unlockedAt', 'seenAt', 'progress', 'available', 'count', 'repeatable', 'secret']);
    expect(list[0]).toMatchObject({ count: 0, repeatable: false, secret: false });
    expect(list.find((m: Medal) => m.code === 'especiais-bem-vindo')).toMatchObject({ count: 1, repeatable: false });
    expect(list[0]).toMatchObject({ code: 'espanha-primeiro-tijolo', group: 'Rumo à Espanha', tier: 'BRONZE', glyph: '1º', name: 'Primeiro tijolo', unlockedAt: null, seenAt: null, progress: { current: 0, target: 1 }, available: true });
    expect(list.filter((m: Medal) => m.unlockedAt).map((m: Medal) => m.code)).toEqual(['especiais-bem-vindo']);
    expect(list.filter((m: Medal) => !m.available)).toEqual([]);
  });
  it('needs auth', async () => {
    expect((await app.inject({ method: 'GET', url: '/achievements' })).statusCode).toBe(401);
  });
});

describe('evaluation after a write', () => {
  it('a deposit unlocks on the write itself, with the exact limit (9.999,99 vs 10.000)', async () => {
    const { id } = await brl();
    expect((await deposit(id, '9999.99')).statusCode).toBe(201);
    expect(await stored()).toEqual(['espanha-primeiro-tijolo']); // no GET /achievements yet
    await deposit(id, '0.01');
    expect(await stored()).toEqual(['espanha-dez-mil', 'espanha-primeiro-tijolo']);
    expect((await shelf())['espanha-um-terco-do-caminho']).toMatchObject({ unlockedAt: null, progress: { current: 10000, target: 25000 } });
  });

  it('a medal is never revoked, and keeps its first unlockedAt, when the data falls back under the limit', async () => {
    const { id } = await brl();
    await deposit(id, '10000');
    const before = (await shelf())['espanha-dez-mil'];
    expect(before.unlockedAt).not.toBeNull();
    expect((await post(`/reserves/${id}/moves`, { date: T, kind: 'WITHDRAW', amount: '9000' })).statusCode).toBe(201);
    const after = (await shelf())['espanha-dez-mil'];
    expect(after.unlockedAt).toBe(before.unlockedAt);
    expect(after.progress).toEqual({ current: 1000, target: 10000 });
  });

  it('a failed write evaluates nothing, and a failing evaluation never breaks the write', async () => {
    const { id } = await brl();
    const spy = vi.spyOn(svc, 'evaluateAfterWrite');
    expect((await post(`/reserves/${id}/moves`, { date: T, kind: 'WITHDRAW', amount: '5' })).statusCode).toBe(422);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRejectedValue(new Error('boom'));
    const res = await deposit(id, '100');
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ amount: '100.00' });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await storedAll()).toEqual([]);
    spy.mockRestore();
    expect((await shelf())['espanha-primeiro-tijolo'].unlockedAt).not.toBeNull(); // the next GET catches up
  });

  it('euro: buys, balance, gain over 5% and a buy under the 30-day average; the write path needs no network', async () => {
    await get('/goals');
    const eur = (await post('/reserves/eur')).json();
    await prisma.quote.createMany({ data: [1, 2, 3, 4, 5].map((n) => ({ pair: 'EUR-BRL', date: toDbDate(addDays(T, -n)), bid: 6.5 })) });
    expect((await post(`/reserves/${eur.id}/fx-buy`, { date: T, eurAmount: '1000', brlAmount: '6000', source: 'EXTERNAL' })).statusCode).toBe(201);
    expect(await stored()).toEqual(['cambio-comprou-na-baixa', 'cambio-mil-euros', 'cambio-primeiro-euro', 'espanha-primeiro-tijolo']);
    // 1000 EUR x 6.2 = 6200 toward Spain; +3.3% is not "acima de 5%".
    expect((await shelf())['espanha-dez-mil'].progress).toEqual({ current: 6200, target: 10000 });
    expect((await shelf())['cambio-cambio-a-favor'].unlockedAt).toBeNull();
    // The quote rises to 6.31 (+5.17%) and the network goes down: a write still answers and evaluates from the cache.
    await prisma.quote.update({ where: { pair_date: { pair: 'EUR-BRL', date: toDbDate(T) } }, data: { bid: 6.31, fetchedAt: new Date(Date.now() - 3_600_000) } });
    eurBid = null;
    expect((await post('/btc/entries', { date: T, sats: 1 })).statusCode).toBe(201);
    expect(await stored()).toContain('cambio-cambio-a-favor');
  });

  it('bitcoin, training inside the goal period, body and the Spain countdown', async () => {
    await post('/btc/entries', { date: T, sats: 100_000 });
    expect(await stored()).toEqual(['bitcoin-cem-mil-sats', 'bitcoin-primeiro-sat']);

    // Sessions before the goal's start do not count; moving the start back makes them count.
    const monday = weekStart(addDays(T, -7));
    for (const n of [0, 1, 2, 3]) await post('/training', { date: addDays(monday, n), type: 'JIU' });
    await post('/training', { date: monday, type: 'GYM' });
    const jiu = await goalOf('TRAINING_JIU'), gym = await goalOf('TRAINING_GYM');
    await send('PATCH', `/goals/${jiu.id}`, { startDate: addDays(monday, 1), deadline: addDays(T, 300) });
    expect((await shelf())['jiu-no-tatame'].progress).toEqual({ current: 3, target: 1 });
    expect((await shelf())['jiu-semana-cheia'].unlockedAt).toBeNull();
    await send('PATCH', `/goals/${jiu.id}`, { startDate: monday });
    await send('PATCH', `/goals/${gym.id}`, { startDate: monday, deadline: addDays(T, 300) });
    expect(await stored()).toEqual(expect.arrayContaining(['jiu-no-tatame', 'jiu-semana-cheia', 'academia-primeira-serie']));
    expect((await shelf())['academia-dobradinha'].progress).toEqual({ current: 1, target: 10 });

    await post('/body/check-ins', { date: addDays(T, -40), weightKg: 85, bodyFatPct: 20, kcalTarget: 2000 });
    expect(await stored()).not.toContain('corpo-consulta-em-dia');
    await send('PUT', `/body/weigh-ins/${addDays(T, -1)}`, { weightKg: 83.9 });
    expect(await stored()).toContain('corpo-primeiro-quilo');
    await post('/body/check-ins', { date: T, weightKg: 82, bodyFatPct: 18, kcalTarget: 2000 });
    expect(await stored()).toEqual(expect.arrayContaining(['corpo-tres-a-menos', 'corpo-mais-seco', 'corpo-consulta-em-dia']));
    expect((await shelf())['corpo-abaixo-de-80']).toMatchObject({ unlockedAt: null, progress: { current: 3, target: 5 } });

    await send('PUT', '/settings', { spainDate: addDays(T, 101) });
    expect(await stored()).not.toContain('especiais-faltam-100');
    await send('PUT', '/settings', { spainDate: addDays(T, 100) });
    expect(await stored()).toContain('especiais-faltam-100');
    expect(await stored()).not.toContain('especiais-faltam-30');
  });

  it('diet: streak medals from the logged days, and the month with 90% of its days', async () => {
    await post('/body/check-ins', { date: addDays(T, -3), weightKg: 85, kcalTarget: 2000 });
    const uid = await userId();
    const log = (date: string, meal: 'CAFE' | 'ALMOCO', kcal: number) =>
      ({ userId: uid, date: toDbDate(date), meal, foodName: 'x', grams: 100, kcal, protein: 0, carbs: 0, fat: 0 });
    // Three closed days on target (limit 2000 + 5%); the day before yesterday sits exactly on the limit.
    await prisma.foodLog.createMany({ data: [-3, -2, -1].flatMap((n) => [log(addDays(T, n), 'CAFE', 1000), log(addDays(T, n), 'ALMOCO', n === -2 ? 1100 : 900)]) });
    const s = await shelf();
    expect(s['dieta-comecou-bem'].unlockedAt).not.toBeNull();
    expect(s['dieta-uma-semana']).toMatchObject({ unlockedAt: null, progress: { current: 3, target: 7 } });
    expect(s['dieta-mes-exemplar'].unlockedAt).toBeNull();
    expect(await get('/diet/streak')).toMatchObject({ current: 3, record: 3 }); // same rule as the diet page
  });

  it('months on pace: three closed months with the Spain goal on pace unlock Ritmo de cruzeiro, Mês completo and Trinca', async () => {
    const { id } = await brl();
    const far = addDays(T, 365);
    // Only the Spain goal had started in the closed months; the others start today.
    for (const kind of ['BTC_SATS', 'TRAINING_JIU', 'TRAINING_GYM', 'WEIGHT']) {
      await send('PATCH', `/goals/${(await goalOf(kind)).id}`, { startDate: T, deadline: far });
    }
    const spain = await goalOf('SPAIN_RESERVE');
    await send('PATCH', `/goals/${spain.id}`, { startDate: addDays(T, -125), deadline: far, deadlineMax: null, target: 1000 });
    expect((await shelf())['espanha-ritmo-de-cruzeiro'].unlockedAt).toBeNull(); // nothing saved: behind once the 5% tolerance runs out
    expect(await stored()).toEqual([]);
    await deposit(id, '1000', addDays(T, -124));
    expect(await stored()).toEqual(expect.arrayContaining(['espanha-ritmo-de-cruzeiro', 'especiais-mes-completo', 'especiais-trinca', 'espanha-vamonos']));
  });
});

describe('seen', () => {
  it('GET /achievements/unseen lists unlocked medals until POST /achievements/seen marks them', async () => {
    const { id } = await brl();
    await deposit(id, '10');
    const unseen = await get('/achievements/unseen');
    expect(unseen.map((m: Medal) => m.code)).toEqual(['espanha-primeiro-tijolo', 'especiais-bem-vindo']); // catalog order
    expect(unseen[0]).toMatchObject({ name: 'Primeiro tijolo', tier: 'BRONZE', seenAt: null });

    const res = await post('/achievements/seen', { codes: ['espanha-primeiro-tijolo', 'espanha-dez-mil', 'nope'] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ seen: 1 }); // locked and unknown codes are ignored
    expect((await get('/achievements/unseen')).map((m: Medal) => m.code)).toEqual(['especiais-bem-vindo']);
    const seen = (await shelf())['espanha-primeiro-tijolo'];
    expect(seen.seenAt).not.toBeNull();
    expect((await post('/achievements/seen', { codes: ['espanha-primeiro-tijolo'] })).json()).toEqual({ seen: 0 }); // idempotent
    expect((await shelf())['espanha-primeiro-tijolo'].seenAt).toBe(seen.seenAt);
    expect(await prisma.achievement.count({ where: { code: 'espanha-dez-mil' } })).toBe(0);
  });
  it('rejects a bad body', async () => {
    expect((await post('/achievements/seen', { codes: [] })).statusCode).toBe(400);
    expect((await post('/achievements/seen', {})).statusCode).toBe(400);
  });
});

describe('A-04: surprise medals', () => {
  it('a locked surprise hides name, rule, glyph and progress; unlocking reveals it', async () => {
    const hidden = (await shelf())['treino-sem-folga'];
    expect(hidden).toMatchObject({ name: '???', glyph: '?', rule: 'Medalha surpresa: desbloqueie para descobrir', progress: null, secret: true, unlockedAt: null, count: 0 });
    expect(JSON.stringify(await get('/achievements'))).not.toMatch(/Sem folga|Sangue frio|Dia perfeito|Ano novo/);
    for (const n of [1, 2, 3, 4, 5, 6]) await post('/training', { date: addDays(T, -n), type: 'JIU' });
    expect((await shelf())['treino-sem-folga']).toMatchObject({ name: '???', unlockedAt: null }); // 6 days in a row
    await post('/training', { date: T, type: 'GYM' }); // the 7th day, any kind of session
    const open = (await shelf())['treino-sem-folga'];
    expect(open).toMatchObject({ name: 'Sem folga', glyph: '7d', rule: 'Treinou 7 dias seguidos', secret: true, count: 1 });
    expect(open.unlockedAt).not.toBeNull();
    expect((await get('/achievements/unseen')).map((m: Medal) => m.name)).toContain('Sem folga');
  });

  it('sangue frio: a priced BTC buy with the wallet exactly 20% down; a buy without price never counts', async () => {
    await post('/btc/entries', { date: addDays(T, -3), sats: 1_000_000, brlPaid: '5000' }); // R$ 500k per BTC
    await post('/btc/entries', { date: addDays(T, -2), sats: 100_000 }); // no price
    await post('/btc/entries', { date: addDays(T, -1), sats: 100_000, brlPaid: '400.01' }); // R$ 400.010: -19,998%
    expect(await storedAll()).not.toContain('portfolio-sangue-frio');
    await post('/btc/entries', { date: T, sats: 100_000, brlPaid: '363.67' }); // pool 1.1M sats cost 5400.01; at this price worth 4000.37 <= 4320.01
    expect(await storedAll()).toContain('portfolio-sangue-frio');
  });
});

describe('A-04: repeatable (monthly) medals', () => {
  const train = async (monthsBack: number) => {
    const end = monthEnd(monthsBack), uid = await userId();
    await prisma.trainingSession.createMany({ data: Array.from({ length: 12 }, (_, i) => ({ userId: uid, date: toDbDate(addDays(end, -i)), type: 'JIU' as const })) });
  };

  it('each month earned is one award: the count goes up ("x2") and the medal comes back to the unseen queue', async () => {
    await get('/goals');
    await train(2);
    await prisma.trainingSession.deleteMany({ where: { date: toDbDate(monthEnd(2)) } });
    expect((await shelf())['treino-mes-forte']).toMatchObject({ unlockedAt: null, count: 0, repeatable: true }); // 11 in the month
    await post('/training', { date: monthEnd(2), type: 'JIU' }); // the 12th, through a write
    expect(await awards('treino-mes-forte')).toEqual([monthKey(monthEnd(2))]);
    const first = (await shelf())['treino-mes-forte'];
    expect(first).toMatchObject({ count: 1, seenAt: null });
    expect((await get('/achievements/unseen')).map((m: Medal) => m.code)).toContain('treino-mes-forte');
    expect((await post('/achievements/seen', { codes: ['treino-mes-forte'] })).json()).toEqual({ seen: 1 }); // one medal, though two rows
    expect((await get('/achievements/unseen')).map((m: Medal) => m.code)).not.toContain('treino-mes-forte');

    await train(1);
    const again = (await shelf())['treino-mes-forte'];
    expect(again).toMatchObject({ count: 2, seenAt: null, unlockedAt: first.unlockedAt }); // first unlock date kept
    expect((await get('/achievements/unseen')).find((m: Medal) => m.code === 'treino-mes-forte')).toMatchObject({ count: 2, name: 'Mês forte' });
    expect((await post('/achievements/seen', { codes: ['treino-mes-forte'] })).json()).toEqual({ seen: 1 });
    expect((await shelf())['treino-mes-forte'].seenAt).not.toBeNull();
    expect((await post('/achievements/seen', { codes: ['treino-mes-forte'] })).json()).toEqual({ seen: 0 });

    // An award is never taken back: the month's sessions go away, the count stays.
    await prisma.trainingSession.deleteMany();
    expect((await shelf())['treino-mes-forte']).toMatchObject({ count: 2, progress: { current: 0, target: 12 } });
  });

  it('aporte: the current month counts as soon as it reaches the minimum (99,99 vs 100), the double (200) and the record', async () => {
    const { id } = await brl();
    expect((await send('PUT', '/contributions/settings', { min: '100' })).statusCode).toBe(200);
    await deposit(id, '50', monthEnd(1)); // last month: under the minimum
    await deposit(id, '99.99');
    expect(await awards('aporte-em-dia')).toEqual([]);
    expect(await awards('aporte-recorde')).toEqual([THIS_MONTH]); // 99.99 beats last month's 50
    expect((await shelf())['aporte-em-dia']).toMatchObject({ unlockedAt: null, count: 0, progress: { current: 99.99, target: 100 } });
    await deposit(id, '0.01');
    expect(await awards('aporte-em-dia')).toEqual([THIS_MONTH]);
    await deposit(id, '99.99');
    expect(await awards('aporte-em-dobro')).toEqual([]);
    await post('/btc/entries', { date: T, sats: 1000, brlPaid: '0.01' }); // BTC counts toward the month: 200.00
    expect(await awards('aporte-em-dobro')).toEqual([THIS_MONTH]);
    // Raising the minimum re-evaluates (the settings write is hooked) and takes nothing back.
    await send('PUT', '/contributions/settings', { min: '150' });
    await deposit(id, '150', monthEnd(1));
    expect(await awards('aporte-em-dia')).toEqual([monthKey(monthEnd(1)), THIS_MONTH]);
    expect(await storedAll()).not.toContain('aporte-tres-seguidos');
    expect((await shelf())['aporte-em-dia']).toMatchObject({ count: 2, repeatable: true });
  });

  it('stress: evaluations and writes in parallel store one award per month and one row per medal, never a 500', async () => {
    const { id } = await brl();
    await send('PUT', '/contributions/settings', { min: '100' });
    await train(1);
    const uid = await userId();
    await prisma.achievementAward.deleteMany();
    await prisma.achievement.deleteMany();
    const results = await Promise.all(Array.from({ length: 24 }, (_, i) =>
      i % 4 === 0 ? deposit(id, '100') : i % 4 === 1 ? send('GET', '/achievements/unseen') : i % 4 === 2 ? send('GET', '/achievements') : svc.evaluate(uid).then(() => ({ statusCode: 200 }))));
    expect(results.filter((r) => r.statusCode >= 500)).toEqual([]);
    const rows = await prisma.achievementAward.findMany();
    expect(new Set(rows.map((r) => `${r.code}|${r.period}`)).size).toBe(rows.length);
    expect(await awards('treino-mes-forte')).toEqual([monthKey(monthEnd(1))]);
    expect(await awards('aporte-em-dia')).toEqual([THIS_MONTH]);
    expect(await awards('aporte-em-dobro')).toEqual([THIS_MONTH]);
    const medals = await prisma.achievement.findMany();
    expect(new Set(medals.map((r) => r.code)).size).toBe(medals.length);
    expect((await shelf())['aporte-em-dia'].count).toBe(1);
  });
});

describe('A-04: portfolio and goals medals', () => {
  it('BTC in the green needs a priced buy: +20% unlocks the 10% medal, not the 25% one; euro bought low adds up', async () => {
    await post('/btc/entries', { date: T, sats: 1_000_000 }); // no price
    expect((await shelf())['portfolio-btc-no-verde'].unlockedAt).toBeNull();
    await post('/btc/entries', { date: T, sats: 1_000_000, brlPaid: '5000' }); // quote 600k: worth 6000
    const s = await shelf();
    expect(s['portfolio-btc-no-verde'].unlockedAt).not.toBeNull();
    expect(s['portfolio-btc-em-alta'].unlockedAt).toBeNull();
    expect(s['portfolio-no-verde'].unlockedAt).toBeNull(); // no euro yet

    const eur = (await post('/reserves/eur')).json();
    await prisma.quote.createMany({ data: [1, 2, 3, 4, 5].map((n) => ({ pair: 'EUR-BRL', date: toDbDate(addDays(T, -n)), bid: 6.5 })) });
    await post(`/reserves/${eur.id}/fx-buy`, { date: T, eurAmount: '99.99', brlAmount: '600', source: 'EXTERNAL' });
    await post(`/reserves/${eur.id}/fx-buy`, { date: T, eurAmount: '50', brlAmount: '325', source: 'EXTERNAL' }); // 6.50: not under the average
    expect((await shelf())['portfolio-euro-na-baixa-100']).toMatchObject({ unlockedAt: null, progress: { current: 99.99, target: 100 } });
    await post(`/reserves/${eur.id}/fx-buy`, { date: T, eurAmount: '0.01', brlAmount: '0.06', source: 'EXTERNAL' });
    const after = await shelf();
    expect(after['portfolio-euro-na-baixa-100'].unlockedAt).not.toBeNull();
    expect(after['portfolio-euro-na-baixa-500'].unlockedAt).toBeNull();
    expect(after['portfolio-no-verde'].unlockedAt).not.toBeNull(); // 6000 + 150 x 6.2 = 6930 over 5925.06 paid
  });

  it('goals: first one reached, 30 days before the deadline or not, and every goal at half', async () => {
    const custom = async (deadline: string) => (await post('/goals', { title: 'Livros', target: 10, unit: 'livros', startDate: addDays(T, -10), deadline, aggregation: 'SUM' })).json();
    const late = await custom(addDays(T, 29));
    expect((await post(`/goals/${late.id}/entries`, { date: T, value: 10 })).statusCode).toBe(201);
    expect(await storedAll()).toContain('metas-primeira-meta');
    expect(await storedAll()).not.toContain('metas-antes-da-hora');
    const early = await custom(addDays(T, 30));
    await post(`/goals/${early.id}/entries`, { date: T, value: 9.99 });
    expect(await storedAll()).not.toContain('metas-antes-da-hora');
    await post(`/goals/${early.id}/entries`, { date: T, value: 0.01 });
    expect(await storedAll()).toContain('metas-antes-da-hora');
    expect((await shelf())['metas-tres-metas']).toMatchObject({ unlockedAt: null, progress: { current: 2, target: 3 } });
    expect((await shelf())['metas-tudo-pela-metade'].progress).toEqual({ current: 0, target: 50 }); // the fixed goals are at zero
  });
});
