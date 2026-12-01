/** Everything the rules look at, as plain numbers. Built by facts.ts; the rules below are pure. */
export type Facts = {
  /** Spain goal: BRL reserves + EUR reserves x quote. `onPaceMonths` = longest run of closed months ending on pace. */
  reserve: { deposits: number; valueBrl: number; target: number; onPaceMonths: number };
  fx: { buys: number; eur: number; buyMonths: number; boughtBelowAvg: boolean; gainPct: number | null };
  btc: { buys: number; sats: number; buyMonths: number };
  /** Sessions inside each TRAINING_* goal's period. */
  training: { jiu: number; gym: number; jiuBestWeek: number; doubleDays: number };
  /** `bestMonthPct` = best month's share of calendar days on the diet (0-100, floored). */
  diet: { streak: number; record: number; bestMonthPct: number };
  body: { startKg: number | null; minKg: number | null; targetKg: number; fatLostPts: number; checkInThisMonth: boolean };
  /** `reached` = fixed goals at target (0-5); `completeMonths` = longest run of closed months with every goal on pace. */
  goals: { configured: boolean; reached: number; completeMonths: number; daysToSpain: number | null };
  /** Closed months only: `bestStreak` = longest run within the overall cap; `under10`/`noOver` = some month did it.
   *  `loggedDays` = days with at least one transaction of any kind. */
  budget: { bestStreak: number; under10: boolean; noOver: boolean; loggedDays: number };
};

export type RuleResult = { unlocked: boolean; progress?: { current: number; target: number }; available: boolean };
type Rule = (f: Facts) => RuleResult;

const r2 = (n: number) => Math.round(n * 100) / 100;
const reach = (current: number, target: number): RuleResult => ({ unlocked: current >= target, progress: { current, target }, available: true });
const flag = (unlocked: boolean): RuleResult => ({ unlocked, available: true });
/** The best streak ever unlocks; the bar shows the streak running now. */
const dietStreak = (days: number): Rule => (f) =>
  ({ unlocked: f.diet.record >= days, progress: { current: Math.min(f.diet.streak, days), target: days }, available: true });
const lostKg = (b: Facts['body']) => (b.startKg === null || b.minKg === null ? 0 : r2(b.startKg - b.minKg));
/** Lowest weight ever against a mark; the bar only makes sense when the start was above it. */
const weighed = (b: Facts['body'], mark: number, unlocked: boolean): RuleResult => ({
  unlocked, available: true,
  ...(b.startKg !== null && b.startKg > mark && { progress: { current: lostKg(b), target: r2(b.startKg - mark) } }),
});

export const RULES: Record<string, Rule> = {
  'espanha-primeiro-tijolo': (f) => reach(f.reserve.deposits, 1),
  'espanha-dez-mil': (f) => reach(f.reserve.valueBrl, 10_000),
  'espanha-um-terco-do-caminho': (f) => reach(f.reserve.valueBrl, 25_000),
  'espanha-reta-final': (f) => reach(f.reserve.valueBrl, 50_000),
  'espanha-vamonos': (f) => reach(f.reserve.valueBrl, f.reserve.target),
  'espanha-ritmo-de-cruzeiro': (f) => reach(f.reserve.onPaceMonths, 3),

  'cambio-primeiro-euro': (f) => reach(f.fx.buys, 1),
  'cambio-mil-euros': (f) => reach(f.fx.eur, 1_000),
  'cambio-cinco-mil-euros': (f) => reach(f.fx.eur, 5_000),
  'cambio-comprou-na-baixa': (f) => flag(f.fx.boughtBelowAvg),
  'cambio-cambio-a-favor': (f) => flag(f.fx.gainPct !== null && f.fx.gainPct > 0.05),
  'cambio-compra-programada': (f) => reach(f.fx.buyMonths, 6),

  'bitcoin-primeiro-sat': (f) => reach(f.btc.buys, 1),
  'bitcoin-cem-mil-sats': (f) => reach(f.btc.sats, 100_000),
  'bitcoin-milionario-em-sats': (f) => reach(f.btc.sats, 1_000_000),
  'bitcoin-meio-caminho': (f) => reach(f.btc.sats, 2_500_000),
  'bitcoin-meta-hodl': (f) => reach(f.btc.sats, 5_000_000),
  'bitcoin-maos-de-diamante': (f) => reach(f.btc.buyMonths, 12),

  'jiu-no-tatame': (f) => reach(f.training.jiu, 1),
  'jiu-vinte-e-cinco': (f) => reach(f.training.jiu, 25),
  'jiu-cinquenta': (f) => reach(f.training.jiu, 50),
  'jiu-centena': (f) => reach(f.training.jiu, 100),
  'jiu-meta-do-ano': (f) => reach(f.training.jiu, 150),
  'jiu-semana-cheia': (f) => reach(f.training.jiuBestWeek, 4),

  'academia-primeira-serie': (f) => reach(f.training.gym, 1),
  'academia-vinte-e-cinco': (f) => reach(f.training.gym, 25),
  'academia-cinquenta': (f) => reach(f.training.gym, 50),
  'academia-centena': (f) => reach(f.training.gym, 100),
  'academia-meta-do-ano': (f) => reach(f.training.gym, 150),
  'academia-dobradinha': (f) => reach(f.training.doubleDays, 10),

  'dieta-comecou-bem': dietStreak(3),
  'dieta-uma-semana': dietStreak(7),
  'dieta-duas-semanas': dietStreak(14),
  'dieta-mes-perfeito': dietStreak(30),
  'dieta-disciplina': dietStreak(100),
  'dieta-mes-exemplar': (f) => reach(f.diet.bestMonthPct, 90),

  'corpo-primeiro-quilo': (f) => reach(lostKg(f.body), 1),
  'corpo-tres-a-menos': (f) => reach(lostKg(f.body), 3),
  'corpo-abaixo-de-80': (f) => weighed(f.body, 80, f.body.minKg !== null && f.body.minKg < 80),
  'corpo-meta-de-peso': (f) => weighed(f.body, f.body.targetKg, f.body.minKg !== null && f.body.minKg <= f.body.targetKg),
  'corpo-mais-seco': (f) => reach(f.body.fatLostPts, 2),
  'corpo-consulta-em-dia': (f) => flag(f.body.checkInThisMonth),

  'orcamento-mes-no-azul': (f) => reach(f.budget.bestStreak, 1),
  'orcamento-trimestre-no-azul': (f) => reach(f.budget.bestStreak, 3),
  'orcamento-semestre-no-azul': (f) => reach(f.budget.bestStreak, 6),
  'orcamento-gastou-menos': (f) => flag(f.budget.under10),
  'orcamento-sem-estouro': (f) => flag(f.budget.noOver),
  'orcamento-tudo-registrado': (f) => reach(f.budget.loggedDays, 30),

  'especiais-mes-completo': (f) => flag(f.goals.completeMonths >= 1),
  'especiais-trinca': (f) => reach(f.goals.completeMonths, 3),
  'especiais-faltam-100': (f) => flag(f.goals.daysToSpain !== null && f.goals.daysToSpain <= 100),
  'especiais-faltam-30': (f) => flag(f.goals.daysToSpain !== null && f.goals.daysToSpain <= 30),
  'especiais-pronto-para-ir': (f) => reach(f.goals.reached, 5),
  'especiais-bem-vindo': (f) => flag(f.goals.configured),
};
