import type { GoalAggregation, GoalKind } from '../../generated/prisma/client.js';
import { toDbDate } from '../../shared/dates.js';

export type GoalStatus = 'AHEAD' | 'ON_TRACK' | 'BEHIND' | 'NO_DATA';
export type GoalSpec = { kind: GoalKind; target: number; startValue: number; startDate: string; deadline: string; deadlineMax: string | null };
export type GoalProgress = {
  current: number; expected: number; status: GoalStatus; progressPct: number;
  monthlyPace: number; monthsLeft: number; activeDeadline: string;
};

const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((toDbDate(to).getTime() - toDbDate(from).getTime()) / DAY_MS);
const monthIndex = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;

/** Weight goes down; so does any goal whose target is below where it started. */
export const isDecreasing = (g: Pick<GoalSpec, 'kind' | 'target' | 'startValue'>) => g.kind === 'WEIGHT' || g.target < g.startValue;

/** Ideal date until it passes, then the limit date (Spain: 30/06 → 30/08). */
export const activeDeadline = (g: GoalSpec, today: string) => (g.deadlineMax && today > g.deadline ? g.deadlineMax : g.deadline);

export function expectedToDate(g: GoalSpec, today: string): number {
  const total = daysBetween(g.startDate, activeDeadline(g, today));
  if (total <= 0) return g.target;
  const elapsed = Math.min(Math.max(daysBetween(g.startDate, today), 0), total);
  return g.startValue + (g.target - g.startValue) * (elapsed / total);
}

export function goalStatus(g: GoalSpec, current: number, today: string): GoalStatus {
  const tolerance = 0.05 * Math.abs(g.target);
  const expected = expectedToDate(g, today);
  const lead = isDecreasing(g) ? expected - current : current - expected; // > 0 means ahead
  if (lead >= tolerance) return 'AHEAD';
  if (lead < -tolerance) return 'BEHIND';
  return 'ON_TRACK';
}

export function monthsLeft(g: GoalSpec, today: string): number {
  const from = Math.max(monthIndex(today), monthIndex(g.startDate));
  return Math.max(1, monthIndex(activeDeadline(g, today)) - from + 1);
}

type Way = Pick<GoalSpec, 'kind' | 'target' | 'startValue'>;
const remaining = (g: Way, current: number) => Math.max(0, isDecreasing(g) ? current - g.target : g.target - current);

export const monthlyPace = (g: GoalSpec, current: number, today: string) => remaining(g, current) / monthsLeft(g, today);

export function progressPct(g: Way, current: number): number {
  const span = g.target - g.startValue;
  if (span === 0) return remaining(g, current) === 0 ? 100 : 0;
  return Math.min(100, Math.max(0, ((current - g.startValue) / span) * 100));
}

/** CUSTOM goals: SUM adds every entry to the start value; LAST is a measurement (latest entry wins). */
export function customValue(aggregation: GoalAggregation, startValue: number, entries: { date: string; value: number }[]): number {
  if (aggregation === 'LAST') {
    const last = [...entries].sort((a, b) => a.date.localeCompare(b.date)).at(-1);
    return last ? last.value : startValue;
  }
  return entries.reduce((sum, e) => sum + e.value, startValue);
}

export function evaluate(g: GoalSpec, current: number, today: string): GoalProgress {
  return {
    current,
    expected: round(expectedToDate(g, today), 2),
    status: goalStatus(g, current, today),
    progressPct: round(progressPct(g, current), 1),
    monthlyPace: round(monthlyPace(g, current, today), 2),
    monthsLeft: monthsLeft(g, today),
    activeDeadline: activeDeadline(g, today),
  };
}

/** A goal with no data point yet (no weigh-in, no entries, zero sessions/sats/reserve) says nothing about pace. */
export const hasData = (kind: GoalKind, current: number | null, entryCount: number) =>
  current !== null && (kind === 'WEIGHT' || (kind === 'CUSTOM' ? entryCount > 0 : current > 0));

/** NO_DATA goals are left out of both counts. */
export const monthSummary = (statuses: GoalStatus[]) => {
  const counted = statuses.filter((s) => s !== 'NO_DATA');
  return { onPace: counted.filter((s) => s !== 'BEHIND').length, total: counted.length };
};
