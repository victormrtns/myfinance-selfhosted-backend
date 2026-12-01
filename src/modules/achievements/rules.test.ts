import { describe, it, expect } from 'vitest';
import { CATALOG } from './catalog.js';
import { RULES, type Facts } from './rules.js';
import { bestRun, boughtBelowAverage, closedMonthEnds, dietDays } from './facts.js';

const zero = (): Facts => ({
  reserve: { deposits: 0, valueBrl: 0, target: 70_000, onPaceMonths: 0 },
  fx: { buys: 0, eur: 0, buyMonths: 0, boughtBelowAvg: false, gainPct: null },
  btc: { buys: 0, sats: 0, buyMonths: 0 },
  training: { jiu: 0, gym: 0, jiuBestWeek: 0, doubleDays: 0 },
  diet: { streak: 0, record: 0, bestMonthPct: 0 },
  body: { startKg: null, minKg: null, targetKg: 77, fatLostPts: 0, checkInThisMonth: false },
  goals: { configured: false, reached: 0, completeMonths: 0, daysToSpain: null },
  budget: { bestStreak: 0, under10: false, noOver: false, loggedDays: 0 },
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
  it('has 54 medals, 9 groups of 6, unique kebab-case codes and one rule each', () => {
    expect(CATALOG).toHaveLength(54);
    expect(new Set(CATALOG.map((m) => m.code)).size).toBe(54);
    for (const m of CATALOG) expect(m.code).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    const groups = new Map<string, number>();
    for (const m of CATALOG) groups.set(m.group, (groups.get(m.group) ?? 0) + 1);
    expect([...groups.values()]).toEqual(Array(9).fill(6));
    expect(Object.keys(RULES).sort()).toEqual(CATALOG.map((m) => m.code).sort());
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
]);
table('cambio', [
  ['cambio-primeiro-euro', { fx: { buys: 0 } }, { fx: { buys: 1 } }],
  ['cambio-mil-euros', { fx: { eur: 999.99 } }, { fx: { eur: 1_000 } }],
  ['cambio-cinco-mil-euros', { fx: { eur: 4_999.99 } }, { fx: { eur: 5_000 } }],
  ['cambio-comprou-na-baixa', { fx: { boughtBelowAvg: false } }, { fx: { boughtBelowAvg: true } }],
  ['cambio-cambio-a-favor', { fx: { gainPct: 0.05 } }, { fx: { gainPct: 0.0501 } }], // "acima de 5%": 5% itself is not enough
  ['cambio-compra-programada', { fx: { buyMonths: 5 } }, { fx: { buyMonths: 6 } }],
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
]);
table('corpo', [
  ['corpo-primeiro-quilo', { body: { startKg: 85, minKg: 84.01 } }, { body: { startKg: 85, minKg: 84 } }],
  ['corpo-tres-a-menos', { body: { startKg: 85, minKg: 82.1 } }, { body: { startKg: 85, minKg: 82 } }],
  ['corpo-abaixo-de-80', { body: { startKg: 85, minKg: 80 } }, { body: { startKg: 85, minKg: 79.9 } }], // "menos de 80": 80 is not enough
  ['corpo-meta-de-peso', { body: { startKg: 85, minKg: 77.1 } }, { body: { startKg: 85, minKg: 77 } }],
  ['corpo-mais-seco', { body: { fatLostPts: 1.99 } }, { body: { fatLostPts: 2 } }],
  ['corpo-consulta-em-dia', { body: { checkInThisMonth: false } }, { body: { checkInThisMonth: true } }],
]);
table('especiais', [
  ['especiais-mes-completo', { goals: { completeMonths: 0 } }, { goals: { completeMonths: 1 } }],
  ['especiais-trinca', { goals: { completeMonths: 2 } }, { goals: { completeMonths: 3 } }],
  ['especiais-faltam-100', { goals: { daysToSpain: 101 } }, { goals: { daysToSpain: 100 } }],
  ['especiais-faltam-30', { goals: { daysToSpain: 31 } }, { goals: { daysToSpain: 30 } }],
  ['especiais-pronto-para-ir', { goals: { reached: 4 } }, { goals: { reached: 5 } }],
  ['especiais-bem-vindo', { goals: { configured: false } }, { goals: { configured: true } }],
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
