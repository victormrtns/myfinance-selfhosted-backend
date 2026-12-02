import { addDays, toDbDate } from '../../shared/dates.js';
import { isDecreasing, progressPct, type GoalSpec, type GoalStatus } from '../goals/engine.js';

/** What REL-02 needs of a goal from GET /goals (listGoals). */
export type GoalView = Pick<GoalSpec, 'kind' | 'target' | 'startValue' | 'startDate'> & {
  id: string; title: string; unit: string; activeDeadline: string;
  current: number | null; expected: number; status: GoalStatus; progressPct: number; monthlyPace: number;
};
export type Point = { date: string; value: number };

export const PROJECTION_DAYS = 60;
const daysBetween = (from: string, to: string) => Math.round((toDbDate(to).getTime() - toDbDate(from).getTime()) / 86_400_000);
const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Keeps the pace from `base` to today: the day the target is reached (ARRIVES), or where it ends at the deadline (SHORT).
 * REACHED = already there; NO_PROGRESS = no move toward the target since `base` (it stays where it is).
 */
export function projection(g: Pick<GoalView, 'kind' | 'target' | 'startValue' | 'activeDeadline'>, current: number, base: Point, today: string) {
  const dec = isDecreasing(g);
  const left = dec ? current - g.target : g.target - current;
  if (left <= 0) return { kind: 'REACHED' as const, arrival: null, valueAtDeadline: current, pctAtDeadline: 100 };
  const days = daysBetween(base.date, today);
  const gained = dec ? base.value - current : current - base.value;
  if (days <= 0 || gained <= 0) {
    return { kind: 'NO_PROGRESS' as const, arrival: null, valueAtDeadline: current, pctAtDeadline: Math.round(progressPct(g, current)) };
  }
  const perDay = gained / days;
  const need = Math.ceil(left / perDay);
  const toDeadline = Math.max(0, daysBetween(today, g.activeDeadline));
  if (need <= toDeadline) return { kind: 'ARRIVES' as const, arrival: addDays(today, need), valueAtDeadline: g.target, pctAtDeadline: 100 };
  const end = r2(current + (dec ? -perDay : perDay) * toDeadline);
  return { kind: 'SHORT' as const, arrival: null, valueAtDeadline: end, pctAtDeadline: Math.round(progressPct(g, end)) };
}

/** > 0 ahead of the ideal line, < 0 behind, as a share of the whole way (so kg and R$ compare). */
const lead = (g: GoalView) => {
  const diff = isDecreasing(g) ? g.expected - g.current! : g.current! - g.expected;
  return diff / (Math.abs(g.target - g.startValue) || Math.abs(g.target) || 1);
};

/**
 * One goal of REL-02. `past` = its value PROJECTION_DAYS ago (null = none then), `history` = values on past days
 * (month ends), which become the real line between the start and today.
 */
export function goalReport(g: GoalView, today: string, past: number | null, history: readonly { date: string; value: number | null }[]) {
  const ideal: Point[] = [{ date: g.startDate, value: g.startValue }, { date: g.activeDeadline, value: g.target }];
  const dto = { id: g.id, title: g.title, unit: g.unit, kind: g.kind, target: g.target, startValue: g.startValue, startDate: g.startDate, deadline: g.activeDeadline, monthlyPace: g.monthlyPace, ideal };
  if (g.status === 'NO_DATA' || g.current === null) {
    return { ...dto, status: 'NO_DATA' as const, current: g.current, expected: g.expected, diff: null, lead: null, projection: null, real: [] as Point[] };
  }
  const pastDay = addDays(today, -PROJECTION_DAYS);
  // Started within the window, or nothing recorded back then: the pace counts from the goal's start.
  const from: Point = g.startDate > pastDay || past === null ? { date: g.startDate, value: g.startValue } : { date: pastDay, value: past };
  const mid = history.filter((p): p is Point => p.value !== null && p.date > g.startDate && p.date < today);
  return {
    ...dto, status: g.status, current: g.current, expected: g.expected, diff: r2(g.current - g.expected), lead: lead(g),
    projection: projection(g, g.current, from, today),
    real: g.startDate <= today ? [{ date: g.startDate, value: g.startValue }, ...mid, { date: today, value: g.current }] : [],
  };
}

/** Most behind first, most ahead last; goals with no data at the very end. Stable otherwise. */
export const sortReports = <T extends { lead: number | null }>(xs: readonly T[]) =>
  [...xs].sort((a, b) => (a.lead === null ? 1 : 0) - (b.lead === null ? 1 : 0) || (a.lead ?? 0) - (b.lead ?? 0));
