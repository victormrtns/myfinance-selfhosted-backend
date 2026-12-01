import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { Prisma } from '../../generated/prisma/client.js';
import type { GoalSpec } from '../goals/engine.js';
import { BASE, CATALOG } from './catalog.js';
import { RULES, type Facts } from './rules.js';
import {
  aheadOfLine, belowAverage, bestConsecutive, bestRun, boughtBelowAverage, boughtInTheRed, closedMonthEnds, contributionMonths, dietDays,
  recordMonths, weekendIn, yearLowMonths,
} from './facts.js';

const zero = (): Facts => ({
  reserve: { deposits: 0, valueBrl: 0, target: 70_000, onPaceMonths: 0, depositMonthsRun: 0 },
  fx: { buys: 0, eur: 0, buyMonths: 0, boughtBelowAvg: false, gainPct: null, eurBelowAvg: 0 },
  btc: { buys: 0, sats: 0, buyMonths: 0, gainPct: null, boughtBelowAvg: false, coldBlood: false },
  portfolio: { gainPct: null },
  training: { jiu: 0, gym: 0, jiuBestWeek: 0, doubleDays: 0, strongMonths: [], thisMonth: 0, weeksRun: 0, daysRun: 0, newYear: false },
  diet: { streak: 0, record: 0, bestMonthPct: 0, weekendIn: false, recordMonths: [] },
  body: { startKg: null, minKg: null, targetKg: 77, fatLostPts: 0, checkInThisMonth: false, weighWeeksRun: 0, yearLowMonths: [] },
  goals: { configured: false, reached: 0, completeMonths: 0, daysToSpain: null, reachedAny: 0, early: false, minProgressPct: 0, aheadMonths: [] },
  budget: { bestStreak: 0, under10: false, noOver: false, loggedDays: 0 },
  contrib: { min: 1000, thisMonth: 0, hitMonths: [], doubleMonths: [], recordMonths: [], bestStreak: 0 },
  special: { perfectDay: false, medals: 0 },
});
type Patch = { [K in keyof Facts]?: Partial<Facts[K]> };
const facts = (p: Patch): Facts => {
  const f = zero();
  for (const k of Object.keys(p) as (keyof Facts)[]) Object.assign(f[k], p[k]);
  return f;
};
const unlocked = (code: string, p: Patch) => RULES[code](facts(p)).unlocked;
/** [code, facts just under the limit, facts exactly on it] */
const table = (group: string, rows: [string, Patch, Patch][]) =>
  describe(group, () => {
    it.each(rows)('%s: locked just under the limit, unlocked on it', (code, under, at) => {
      expect(unlocked(code, under)).toBe(false);
      expect(unlocked(code, at)).toBe(true);
    });
    it('covers the whole group', () => {
      expect(rows.map((r) => r[0])).toEqual(CATALOG.filter((m) => m.code.startsWith(`${group}-`)).map((m) => m.code));
    });
  });

describe('catalog', () => {
  it('the original 54 (9 groups of 6) are all still there, untouched', () => {
    expect(BASE).toHaveLength(54);
    const groups = new Map<string, number>();
    for (const m of BASE) groups.set(m.group, (groups.get(m.group) ?? 0) + 1);
    expect([...groups.values()]).toEqual(Array(9).fill(6));
    for (const m of BASE) expect(CATALOG).toContain(m);
    expect(BASE.filter((m) => m.repeatable || m.secret)).toEqual([]);
    // Fingerprint of code + rule text, so a rename or a reworded rule fails here.
    expect(createHash('sha256').update(BASE.map((m) => `${m.code}|${m.rule}`).join('\n')).digest('hex').slice(0, 16)).toBe('9e2a87fb904432df');
  });
  it('has 89 medals with unique kebab-case codes, one rule each, and every group in one block', () => {
    expect(CATALOG).toHaveLength(89);
    expect(new Set(CATALOG.map((m) => m.code)).size).toBe(89);
    for (const m of CATALOG) expect(m.code).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(Object.keys(RULES).sort()).toEqual(CATALOG.map((m) => m.code).sort());
    const order = CATALOG.map((m) => m.group).filter((g, i, all) => g !== all[i - 1]);
    expect(new Set(order).size).toBe(order.length);
    expect(order).toHaveLength(13);
    expect(CATALOG.filter((m) => m.repeatable).map((m) => m.code)).toEqual([
      'aporte-em-dia', 'aporte-recorde', 'aporte-em-dobro', 'treino-mes-forte', 'dieta-recorde-mensal', 'corpo-menor-peso-do-ano', 'metas-mes-adiantado',
    ]);
    expect(CATALOG.filter((m) => m.secret).map((m) => m.code)).toEqual(['portfolio-sangue-frio', 'treino-sem-folga', 'especiais-dia-perfeito', 'especiais-ano-novo']);
  });
  it('only repeatable medals report periods', () => {
    for (const m of CATALOG) expect(RULES[m.code](zero()).periods !== undefined).toBe(!!m.repeatable);
  });
  it('with no data nothing is unlocked, and every medal is available', () => {
    const results = CATALOG.map((m) => ({ code: m.code, ...RULES[m.code](zero()) }));
    expect(results.filter((r) => r.unlocked)).toEqual([]);
    expect(results.filter((r) => !r.available)).toEqual([]);
  });
});

table('espanha', [
  ['espanha-primeiro-tijolo', { reserve: { deposits: 0 } }, { reserve: { deposits: 1 } }],
  ['espanha-dez-mil', { reserve: { valueBrl: 9_999.99 } }, { reserve: { valueBrl: 10_000 } }],
  ['espanha-um-terco-do-caminho', { reserve: { valueBrl: 24_999.99 } }, { reserve: { valueBrl: 25_000 } }],
  ['espanha-reta-final', { reserve: { valueBrl: 49_999.99 } }, { reserve: { valueBrl: 50_000 } }],
  ['espanha-vamonos', { reserve: { valueBrl: 69_999.99 } }, { reserve: { valueBrl: 70_000 } }],
  ['espanha-ritmo-de-cruzeiro', { reserve: { onPaceMonths: 2 } }, { reserve: { onPaceMonths: 3 } }],
  ['espanha-meia-mala', { reserve: { valueBrl: 34_999.99 } }, { reserve: { valueBrl: 35_000 } }],
  ['espanha-formiguinha', { reserve: { depositMonthsRun: 5 } }, { reserve: { depositMonthsRun: 6 } }],
]);
table('aporte', [
  ['aporte-em-dia', { contrib: { hitMonths: [] } }, { contrib: { hitMonths: ['2027-01'] } }],
  ['aporte-tres-seguidos', { contrib: { bestStreak: 2 } }, { contrib: { bestStreak: 3 } }],
  ['aporte-seis-seguidos', { contrib: { bestStreak: 5 } }, { contrib: { bestStreak: 6 } }],
  ['aporte-doze-seguidos', { contrib: { bestStreak: 11 } }, { contrib: { bestStreak: 12 } }],
  ['aporte-recorde', { contrib: { recordMonths: [] } }, { contrib: { recordMonths: ['2027-02'] } }],
  ['aporte-em-dobro', { contrib: { doubleMonths: [] } }, { contrib: { doubleMonths: ['2027-01'] } }],
]);
table('cambio', [
  ['cambio-primeiro-euro', { fx: { buys: 0 } }, { fx: { buys: 1 } }],
  ['cambio-mil-euros', { fx: { eur: 999.99 } }, { fx: { eur: 1_000 } }],
  ['cambio-cinco-mil-euros', { fx: { eur: 4_999.99 } }, { fx: { eur: 5_000 } }],
  ['cambio-comprou-na-baixa', { fx: { boughtBelowAvg: false } }, { fx: { boughtBelowAvg: true } }],
  ['cambio-cambio-a-favor', { fx: { gainPct: 0.05 } }, { fx: { gainPct: 0.0501 } }], // "acima de 5%": 5% itself is not enough
  ['cambio-compra-programada', { fx: { buyMonths: 5 } }, { fx: { buyMonths: 6 } }],
  ['cambio-cliente-da-casa', { fx: { buys: 9 } }, { fx: { buys: 10 } }],
  ['cambio-dez-mil-euros', { fx: { eur: 9_999.99 } }, { fx: { eur: 10_000 } }],
]);
table('portfolio', [
  ['portfolio-euro-na-baixa-100', { fx: { eurBelowAvg: 99.99 } }, { fx: { eurBelowAvg: 100 } }],
  ['portfolio-euro-na-baixa-500', { fx: { eurBelowAvg: 499.99 } }, { fx: { eurBelowAvg: 500 } }],
  ['portfolio-euro-na-baixa-1000', { fx: { eurBelowAvg: 999.99 } }, { fx: { eurBelowAvg: 1_000 } }],
  ['portfolio-btc-na-baixa', { btc: { boughtBelowAvg: false } }, { btc: { boughtBelowAvg: true } }],
  ['portfolio-btc-no-verde', { btc: { gainPct: 0.0999 } }, { btc: { gainPct: 0.1 } }],
  ['portfolio-btc-em-alta', { btc: { gainPct: 0.2499 } }, { btc: { gainPct: 0.25 } }],
  ['portfolio-btc-dobrou', { btc: { gainPct: 0.9999 } }, { btc: { gainPct: 1 } }],
  ['portfolio-euro-forte', { fx: { gainPct: 0.0999 } }, { fx: { gainPct: 0.1 } }],
  ['portfolio-no-verde', { portfolio: { gainPct: 0 } }, { portfolio: { gainPct: 0.0001 } }], // "no verde": zero is not green
  ['portfolio-sangue-frio', { btc: { coldBlood: false } }, { btc: { coldBlood: true } }],
]);
table('treino', [
  ['treino-mes-forte', { training: { strongMonths: [], thisMonth: 11 } }, { training: { strongMonths: ['2027-01'], thisMonth: 12 } }],
  ['treino-constancia', { training: { weeksRun: 3 } }, { training: { weeksRun: 4 } }],
  ['treino-sem-folga', { training: { daysRun: 6 } }, { training: { daysRun: 7 } }],
]);
table('metas', [
  ['metas-primeira-meta', { goals: { reachedAny: 0 } }, { goals: { reachedAny: 1 } }],
  ['metas-tres-metas', { goals: { reachedAny: 2 } }, { goals: { reachedAny: 3 } }],
  ['metas-antes-da-hora', { goals: { early: false, reachedAny: 5 } }, { goals: { early: true } }],
  ['metas-tudo-pela-metade', { goals: { minProgressPct: 49 } }, { goals: { minProgressPct: 50 } }],
  ['metas-mes-adiantado', { goals: { aheadMonths: [], completeMonths: 9 } }, { goals: { aheadMonths: ['2027-01'] } }],
]);
table('bitcoin', [
  ['bitcoin-primeiro-sat', { btc: { buys: 0 } }, { btc: { buys: 1 } }],
  ['bitcoin-cem-mil-sats', { btc: { sats: 99_999 } }, { btc: { sats: 100_000 } }],
  ['bitcoin-milionario-em-sats', { btc: { sats: 999_999 } }, { btc: { sats: 1_000_000 } }],
  ['bitcoin-meio-caminho', { btc: { sats: 2_499_999 } }, { btc: { sats: 2_500_000 } }],
  ['bitcoin-meta-hodl', { btc: { sats: 4_999_999 } }, { btc: { sats: 5_000_000 } }],
  ['bitcoin-maos-de-diamante', { btc: { buyMonths: 11 } }, { btc: { buyMonths: 12 } }],
]);
table('jiu', [
  ['jiu-no-tatame', { training: { jiu: 0, gym: 9 } }, { training: { jiu: 1 } }],
  ['jiu-vinte-e-cinco', { training: { jiu: 24 } }, { training: { jiu: 25 } }],
  ['jiu-cinquenta', { training: { jiu: 49 } }, { training: { jiu: 50 } }],
  ['jiu-centena', { training: { jiu: 99 } }, { training: { jiu: 100 } }],
  ['jiu-meta-do-ano', { training: { jiu: 149 } }, { training: { jiu: 150 } }],
  ['jiu-semana-cheia', { training: { jiuBestWeek: 3 } }, { training: { jiuBestWeek: 4 } }],
]);
table('academia', [
  ['academia-primeira-serie', { training: { gym: 0, jiu: 9 } }, { training: { gym: 1 } }],
  ['academia-vinte-e-cinco', { training: { gym: 24 } }, { training: { gym: 25 } }],
  ['academia-cinquenta', { training: { gym: 49 } }, { training: { gym: 50 } }],
  ['academia-centena', { training: { gym: 99 } }, { training: { gym: 100 } }],
  ['academia-meta-do-ano', { training: { gym: 149 } }, { training: { gym: 150 } }],
  ['academia-dobradinha', { training: { doubleDays: 9 } }, { training: { doubleDays: 10 } }],
]);
table('dieta', [
  ['dieta-comecou-bem', { diet: { record: 2 } }, { diet: { record: 3 } }],
  ['dieta-uma-semana', { diet: { record: 6 } }, { diet: { record: 7 } }],
  ['dieta-duas-semanas', { diet: { record: 13 } }, { diet: { record: 14 } }],
  ['dieta-mes-perfeito', { diet: { record: 29 } }, { diet: { record: 30 } }],
  ['dieta-disciplina', { diet: { record: 99 } }, { diet: { record: 100 } }],
  ['dieta-mes-exemplar', { diet: { bestMonthPct: 89 } }, { diet: { bestMonthPct: 90 } }],
  ['dieta-fim-de-semana', { diet: { weekendIn: false, record: 99 } }, { diet: { weekendIn: true } }],
  ['dieta-recorde-mensal', { diet: { recordMonths: [] } }, { diet: { recordMonths: ['2027-02'] } }],
]);
table('corpo', [
  ['corpo-primeiro-quilo', { body: { startKg: 85, minKg: 84.01 } }, { body: { startKg: 85, minKg: 84 } }],
  ['corpo-tres-a-menos', { body: { startKg: 85, minKg: 82.1 } }, { body: { startKg: 85, minKg: 82 } }],
  ['corpo-abaixo-de-80', { body: { startKg: 85, minKg: 80 } }, { body: { startKg: 85, minKg: 79.9 } }], // "menos de 80": 80 is not enough
  ['corpo-meta-de-peso', { body: { startKg: 85, minKg: 77.1 } }, { body: { startKg: 85, minKg: 77 } }],
  ['corpo-mais-seco', { body: { fatLostPts: 1.99 } }, { body: { fatLostPts: 2 } }],
  ['corpo-consulta-em-dia', { body: { checkInThisMonth: false } }, { body: { checkInThisMonth: true } }],
  ['corpo-balanca-em-dia', { body: { weighWeeksRun: 3 } }, { body: { weighWeeksRun: 4 } }],
  ['corpo-menor-peso-do-ano', { body: { yearLowMonths: [] } }, { body: { yearLowMonths: ['2027-03'] } }],
]);
table('especiais', [
  ['especiais-mes-completo', { goals: { completeMonths: 0 } }, { goals: { completeMonths: 1 } }],
  ['especiais-trinca', { goals: { completeMonths: 2 } }, { goals: { completeMonths: 3 } }],
  ['especiais-faltam-100', { goals: { daysToSpain: 101 } }, { goals: { daysToSpain: 100 } }],
  ['especiais-faltam-30', { goals: { daysToSpain: 31 } }, { goals: { daysToSpain: 30 } }],
  ['especiais-pronto-para-ir', { goals: { reached: 4 } }, { goals: { reached: 5 } }],
  ['especiais-bem-vindo', { goals: { configured: false } }, { goals: { configured: true } }],
  ['especiais-colecionador', { special: { medals: 24 } }, { special: { medals: 25 } }],
  ['especiais-dia-perfeito', { special: { perfectDay: false } }, { special: { perfectDay: true } }],
  ['especiais-ano-novo', { training: { newYear: false, jiu: 99 } }, { training: { newYear: true } }],
]);

table('orcamento', [
  ['orcamento-mes-no-azul', { budget: { bestStreak: 0 } }, { budget: { bestStreak: 1 } }],
  ['orcamento-trimestre-no-azul', { budget: { bestStreak: 2 } }, { budget: { bestStreak: 3 } }],
  ['orcamento-semestre-no-azul', { budget: { bestStreak: 5 } }, { budget: { bestStreak: 6 } }],
  ['orcamento-gastou-menos', { budget: { under10: false } }, { budget: { under10: true } }],
  ['orcamento-sem-estouro', { budget: { noOver: false } }, { budget: { noOver: true } }],
  ['orcamento-tudo-registrado', { budget: { loggedDays: 29 } }, { budget: { loggedDays: 30 } }],
]);

describe('progress', () => {
  it('reports current/target for countable medals', () => {
    expect(RULES['espanha-dez-mil'](facts({ reserve: { valueBrl: 2_500 } })).progress).toEqual({ current: 2_500, target: 10_000 });
    expect(RULES['espanha-vamonos'](facts({ reserve: { valueBrl: 100, target: 80_000 } })).progress).toEqual({ current: 100, target: 80_000 });
  });
  it('diet: the record unlocks, the bar shows the streak running now', () => {
    expect(RULES['dieta-uma-semana'](facts({ diet: { record: 9, streak: 2 } }))).toEqual({ unlocked: true, progress: { current: 2, target: 7 }, available: true });
  });
  it('weight marks: kilos lost out of the kilos between the start and the mark; no bar when the start is already under it', () => {
    expect(RULES['corpo-abaixo-de-80'](facts({ body: { startKg: 85, minKg: 83 } })).progress).toEqual({ current: 2, target: 5 });
    expect(RULES['corpo-abaixo-de-80'](facts({ body: { startKg: 79, minKg: 79 } }))).toEqual({ unlocked: true, available: true });
    expect(RULES['corpo-primeiro-quilo'](facts({ body: { startKg: 80.3, minKg: 79.3 } })).unlocked).toBe(true); // float noise
  });
  it('no countdown yet (no settings) keeps the Spain countdown medals locked', () => {
    expect(unlocked('especiais-faltam-100', {})).toBe(false);
    expect(unlocked('especiais-faltam-100', { goals: { daysToSpain: -3 } })).toBe(true);
  });
});

describe('fact helpers', () => {
  it('bestRun: longest run of true', () => {
    expect(bestRun([])).toBe(0);
    expect(bestRun([true, true, false, true, true, true, false])).toBe(3);
  });
  it('closedMonthEnds: only months already over', () => {
    expect(closedMonthEnds('2026-12-10', '2027-03-01')).toEqual(['2026-12-31', '2027-01-31', '2027-02-28']);
    expect(closedMonthEnds('2026-12-10', '2026-12-31')).toEqual([]);
    expect(closedMonthEnds('2026-12-10', '2027-01-01')).toEqual(['2026-12-31']);
  });
  it('boughtBelowAverage: strictly under the 30-day average, and only with enough quoted days', () => {
    const q = (n: number, bid: number, end = '2027-03-01') =>
      Array.from({ length: n }, (_, i) => ({ date: new Date(Date.parse(end) - (i + 1) * 86_400_000).toISOString().slice(0, 10), bid }));
    expect(boughtBelowAverage([{ date: '2027-03-01', rate: 5.99 }], q(5, 6))).toBe(true);
    expect(boughtBelowAverage([{ date: '2027-03-01', rate: 6 }], q(5, 6))).toBe(false);
    expect(boughtBelowAverage([{ date: '2027-03-01', rate: 5 }], q(4, 6))).toBe(false); // too little history
    expect(boughtBelowAverage([{ date: '2027-03-01', rate: 5 }], [{ date: '2027-03-01', bid: 9 }, ...q(5, 6, '2027-01-20')])).toBe(false); // outside the window
  });
  it('dietDays: one entry per day since the first check-in, with the target in force and distinct meals', () => {
    const days = dietDays(
      [{ date: '2027-01-02', kcal: 500 }, { date: '2027-01-02', kcal: 700.004 }, { date: '2027-01-04', kcal: 100 }],
      [{ date: '2027-01-02', kcalTarget: 2000 }, { date: '2027-01-04', kcalTarget: 1800 }], '2027-01-04');
    expect(days).toEqual([
      { date: '2027-01-02', mealsLogged: 2, kcal: 1200, kcalTarget: 2000 },
      { date: '2027-01-03', mealsLogged: 0, kcal: 0, kcalTarget: 2000 },
      { date: '2027-01-04', mealsLogged: 1, kcal: 100, kcalTarget: 1800 },
    ]);
    expect(dietDays([{ date: '2027-01-02', kcal: 500 }], [], '2027-01-04')).toEqual([]);
  });
});

describe('repeatable medals', () => {
  it('report every month earned, and the bar is this month against the mark', () => {
    const f = facts({ contrib: { min: 1500, thisMonth: 1499.99, hitMonths: ['2027-01', '2027-02'], doubleMonths: [] }, training: { thisMonth: 7 } });
    expect(RULES['aporte-em-dia'](f)).toEqual({ unlocked: true, available: true, periods: ['2027-01', '2027-02'], progress: { current: 1499.99, target: 1500 } });
    expect(RULES['aporte-em-dobro'](f)).toEqual({ unlocked: false, available: true, periods: [], progress: { current: 1499.99, target: 3000 } });
    expect(RULES['treino-mes-forte'](f).progress).toEqual({ current: 7, target: 12 });
    expect(RULES['aporte-em-dia'](facts({ contrib: { min: 0 } })).progress).toBeUndefined(); // no minimum, no bar
  });
});

describe('A-04 fact helpers', () => {
  const q = (n: number, bid: number, end: string) =>
    Array.from({ length: n }, (_, i) => ({ date: new Date(Date.parse(end) - (i + 1) * 86_400_000).toISOString().slice(0, 10), bid }));

  it('belowAverage: per buy, strictly under the average (euro sum and BTC use it)', () => {
    const quotes = q(5, 6, '2027-03-01');
    expect(belowAverage({ date: '2027-03-01', rate: 5.999999 }, quotes)).toBe(true);
    expect(belowAverage({ date: '2027-03-01', rate: 6 }, quotes)).toBe(false);
    expect(belowAverage({ date: '2027-03-01', rate: 1 }, quotes.slice(1))).toBe(false); // 4 quoted days: not enough
    expect(boughtBelowAverage([{ date: '2027-03-01', rate: 399_999 }], q(5, 400_000, '2027-03-01'))).toBe(true); // BTC, R$ per BTC
  });

  it('bestConsecutive: days, weeks and months in a row, in any order and with repeats', () => {
    const nextDay = (d: string) => new Date(Date.parse(d) + 86_400_000).toISOString().slice(0, 10);
    expect(bestConsecutive([], nextDay)).toBe(0);
    expect(bestConsecutive(['2027-01-31', '2027-02-01', '2027-02-01', '2027-01-30', '2027-02-03'], nextDay)).toBe(3); // across the month
    expect(bestConsecutive(['2027-01-01', '2027-01-03'], nextDay)).toBe(1);
  });

  it('recordMonths: strictly above every earlier month; the first month and a tie are not records', () => {
    expect(recordMonths([['2027-01', 10]])).toEqual([]);
    expect(recordMonths([['2027-01', 10], ['2027-02', 10], ['2027-03', 10.01], ['2027-04', 5], ['2027-05', 11]])).toEqual(['2027-03', '2027-05']);
    expect(recordMonths([['2027-01', -5], ['2027-02', 0]])).toEqual([]); // nothing put away is no record
  });

  it('weekendIn: a Saturday with its own Sunday', () => {
    expect(weekendIn(new Set(['2027-01-02', '2027-01-03']))).toBe(true); // Sat + Sun
    expect(weekendIn(new Set(['2027-01-03', '2027-01-09']))).toBe(false); // Sun + next Sat
    expect(weekendIn(new Set(['2027-01-01', '2027-01-02']))).toBe(false); // Fri + Sat
  });

  it('yearLowMonths: under every earlier weighing of the year, after 5 of them; a tie does not count; a new year starts over', () => {
    const w = (date: string, weightKg: number) => ({ date, weightKg });
    const jan = [1, 2, 3, 4, 5].map((d) => w(`2027-01-0${d}`, 85));
    expect(yearLowMonths([...jan.slice(1), w('2027-01-20', 80)])).toEqual([]); // only 4 before it
    expect(yearLowMonths([...jan, w('2027-01-20', 85)])).toEqual([]);
    expect(yearLowMonths([...jan, w('2027-01-20', 84.9), w('2027-02-10', 84.9), w('2027-03-02', 84.8), w('2027-03-09', 84.7)])).toEqual(['2027-01', '2027-03']);
    expect(yearLowMonths([...jan, w('2028-01-01', 70)])).toEqual([]);
  });

  it('boughtInTheRed: a priced buy with the priced pool at -20% or worse, valued at that buy\'s price', () => {
    const first = { sats: 1_000_000, brlPaid: '5000.00' }; // R$ 500k per BTC
    expect(boughtInTheRed([first])).toBe(false);
    expect(boughtInTheRed([first, { sats: 100_000, brlPaid: '400.00' }])).toBe(true); // 400k: exactly -20%
    expect(boughtInTheRed([first, { sats: 100_000, brlPaid: '400.01' }])).toBe(false); // -19.998%
    expect(boughtInTheRed([first, { sats: 100_000, brlPaid: null }])).toBe(false); // no price: does not count
    expect(boughtInTheRed([{ sats: 1_000_000, brlPaid: null }, { sats: 100_000, brlPaid: '1.00' }])).toBe(false); // unpriced pool has no cost
    expect(boughtInTheRed([first, { sats: -1_000_000, brlPaid: null }, { sats: 100_000, brlPaid: '1.00' }])).toBe(false); // sold out first
  });

  it('aheadOfLine: on the ideal line counts, a hair under does not; weight goes the other way', () => {
    const up: GoalSpec = { kind: 'CUSTOM', target: 100, startValue: 0, startDate: '2027-01-01', deadline: '2027-04-11', deadlineMax: null }; // 100 days
    expect(aheadOfLine(up, 50, '2027-02-20')).toBe(true); // day 50: expected 50
    expect(aheadOfLine(up, 49.99, '2027-02-20')).toBe(false); // goalStatus would still call this on pace
    const down: GoalSpec = { ...up, kind: 'WEIGHT', startValue: 87, target: 77 };
    expect(aheadOfLine(down, 82, '2027-02-20')).toBe(true);
    expect(aheadOfLine(down, 82.01, '2027-02-20')).toBe(false);
  });

  it('contributionMonths: exact minimum, exact double, records and the streak; the current month counts once it is there', () => {
    const D = (n: number) => new Prisma.Decimal(n);
    const parts = new Map(Object.entries({
      '2027-01': { reserveBrl: D(999.99), eurBrl: D(0), btcBrl: D(0) },
      '2027-02': { reserveBrl: D(500), eurBrl: D(300), btcBrl: D(200) }, // 1000.00 across the three sources
      '2027-03': { reserveBrl: D(1999.99), eurBrl: D(0), btcBrl: D(0) },
      // April: nothing
      '2027-05': { reserveBrl: D(2000), eurBrl: D(0), btcBrl: D(0) },
      '2027-06': { reserveBrl: D(1000), eurBrl: D(0), btcBrl: D(0) },
      '2027-07': { reserveBrl: D(9000), eurBrl: D(0), btcBrl: D(0) }, // the future: ignored
    }));
    expect(contributionMonths(parts, 1000, '2027-06-10')).toEqual({
      min: 1000, thisMonth: 1000,
      hitMonths: ['2027-02', '2027-03', '2027-05', '2027-06'], doubleMonths: ['2027-05'], recordMonths: ['2027-02', '2027-03', '2027-05'], bestStreak: 2,
    });
    expect(contributionMonths(parts, 0, '2027-06-10')).toMatchObject({ hitMonths: [], doubleMonths: [], bestStreak: 0 }); // no minimum set and nothing to suggest
    expect(contributionMonths(new Map(), 1000, '2027-06-10')).toEqual({ min: 1000, thisMonth: 0, hitMonths: [], doubleMonths: [], recordMonths: [], bestStreak: 0 });
  });
});
