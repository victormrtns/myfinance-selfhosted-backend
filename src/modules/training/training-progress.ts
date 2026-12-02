import { addDays, monthKey, weekStart } from '../../shared/dates.js';
import type { DayStatus } from '../diet/day-status.js';
import type { TrainingKind } from './training-summary.js';

export type ProgressInput = {
  sessions: { date: string; type: TrainingKind; durationMin: number | null }[];
  weights: { date: string; weightKg: number }[]; // ascending (weigh-ins ∪ check-ins)
  fat: { date: string; bodyFatPct: number }[]; // ascending
  diet: { date: string; status: DayStatus }[];
};

export const YEAR_START = '2027-01-01';
const GOOD_TRAININGS = 3;
const GOOD_DIET_PCT = 80;
const MIN_WEEKS_PER_SIDE = 4;

const r2 = (n: number) => Math.round(n * 100) / 100;
const monthEnd = (m: string) => addDays(`${monthKey(addDays(`${m}-01`, 31))}-01`, -1);

/** Weekly/monthly training × weight × diet as of `date`; everything after `date` is ignored. */
export function trainingProgress(input: ProgressInput, date: string, weeks: number) {
  const sessions = input.sessions.filter((s) => s.date <= date);
  const weights = input.weights.filter((w) => w.date <= date);
  const fat = input.fat.filter((f) => f.date <= date);
  const diet = input.diet.filter((d) => d.date <= date);

  const lastWeightIn = (from: string, to: string) => weights.filter((w) => w.date >= from && w.date <= to).at(-1) ?? null;
  const lastWeightBefore = (day: string) => weights.filter((w) => w.date < day).at(-1) ?? null;
  // IN share among closed days that had a target (IN/OUT); NO_TARGET, IN_PROGRESS and FUTURE don't count.
  const dietPct = (from: string, to: string) => {
    const days = diet.filter((d) => d.date >= from && d.date <= to && (d.status === 'IN' || d.status === 'OUT'));
    return days.length ? Math.round((days.filter((d) => d.status === 'IN').length / days.length) * 100) : null;
  };
  const range = (from: string, to: string) => {
    const xs = sessions.filter((s) => s.date >= from && s.date <= to);
    return {
      jiu: xs.filter((s) => s.type === 'JIU').length,
      gym: xs.filter((s) => s.type === 'GYM').length,
      minutes: xs.reduce((n, s) => n + (s.durationMin ?? 0), 0),
    };
  };
  // Change over [from, to]: last weight in the range vs the last one before it (or the range's first).
  const weightChange = (from: string, to: string) => {
    const end = lastWeightIn(from, to);
    const base = lastWeightBefore(from) ?? weights.find((w) => w.date >= from && w.date <= to);
    return end && base && base !== end ? r2(end.weightKg - base.weightKg) : null;
  };

  const first = addDays(weekStart(date), -7 * (weeks - 1));
  const weekRows = Array.from({ length: weeks }, (_, i) => {
    const start = addDays(first, 7 * i), end = addDays(start, 6);
    const t = range(start, end);
    const prev = lastWeightBefore(start), last = lastWeightIn(start, end);
    return {
      start, ...t,
      weightKg: last?.weightKg ?? null,
      dietPct: dietPct(start, end),
      delta: last && prev ? last.weightKg - prev.weightKg : null,
    };
  });

  const monthStats = (m: string) => {
    const t = range(`${m}-01`, monthEnd(m));
    return { trainings: t.jiu + t.gym, minutes: t.minutes, dietPct: dietPct(`${m}-01`, monthEnd(m)), weightChangeKg: weightChange(`${m}-01`, monthEnd(m)) };
  };
  const thisMonth = monthKey(date);
  const prevMonth = monthKey(addDays(`${thisMonth}-01`, -1));

  const yearStartW = weights.find((w) => w.date >= YEAR_START);
  const latestW = weights.at(-1);
  const latestFat = fat.at(-1) ?? null;
  const fatBase = fat.find((f) => f.date >= YEAR_START);
  const year = range(YEAR_START, date);

  const isGood = (w: (typeof weekRows)[number]) => w.jiu + w.gym >= GOOD_TRAININGS && (w.dietPct ?? 0) >= GOOD_DIET_PCT;
  const deltas = (good: boolean) => weekRows.filter((w) => w.delta !== null && isGood(w) === good).map((w) => w.delta!);
  const good = deltas(true), other = deltas(false);
  const avg = (xs: number[]) => r2(xs.reduce((a, b) => a + b, 0) / xs.length);

  const perWeek = new Map<string, number>(), perMonth = new Map<string, number>();
  for (const s of [...sessions].sort((a, b) => a.date.localeCompare(b.date))) {
    perWeek.set(weekStart(s.date), (perWeek.get(weekStart(s.date)) ?? 0) + 1);
    perMonth.set(monthKey(s.date), (perMonth.get(monthKey(s.date)) ?? 0) + 1);
  }
  // Earliest wins a tie: a record is the first time it was reached.
  const best = (m: Map<string, number>) => [...m].reduce<[string, number] | null>((b, x) => (!b || x[1] > b[1] ? x : b), null);
  const bw = best(perWeek), bm = best(perMonth);

  return {
    weeks: weekRows.map(({ delta: _d, ...w }) => w),
    month: { month: thisMonth, ...monthStats(thisMonth) },
    prevMonth: { month: prevMonth, ...monthStats(prevMonth) },
    summary: {
      since: YEAR_START,
      kgLost: yearStartW && latestW && yearStartW !== latestW ? r2(yearStartW.weightKg - latestW.weightKg) : null,
      trainings: year.jiu + year.gym,
      dietPct: dietPct(YEAR_START, date),
      fatPct: latestFat?.bodyFatPct ?? null,
      fatChangePct: latestFat && fatBase && latestFat !== fatBase ? r2(latestFat.bodyFatPct - fatBase.bodyFatPct) : null,
    },
    goodWeeks: good.length >= MIN_WEEKS_PER_SIDE && other.length >= MIN_WEEKS_PER_SIDE
      ? { goodAvgKg: avg(good), otherAvgKg: avg(other), goodWeeks: good.length, otherWeeks: other.length }
      : null,
    records: {
      week: bw && { start: bw[0], trainings: bw[1] },
      month: bm && { month: bm[0], trainings: bm[1] },
    },
  };
}
