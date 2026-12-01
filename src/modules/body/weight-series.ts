import { addDays, toDbDate } from '../../shared/dates.js';

export type WeightPoint = { date: string; weightKg: number; source: 'WEIGH_IN' | 'CHECK_IN'; fasting: boolean | null };

/** One weight series: weigh-ins ∪ check-in weights, ascending; on the same day the weigh-in wins. */
export function mergeWeightSeries(
  weighIns: { date: string; weightKg: number; fasting: boolean }[],
  checkIns: { date: string; weightKg: number }[],
): WeightPoint[] {
  const byDate = new Map<string, WeightPoint>();
  for (const c of checkIns) byDate.set(c.date, { date: c.date, weightKg: c.weightKg, source: 'CHECK_IN', fasting: null });
  for (const w of weighIns) byDate.set(w.date, { date: w.date, weightKg: w.weightKg, source: 'WEIGH_IN', fasting: w.fasting });
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export const WEEKLY_TARGET = 3;
const monday = (day: string) => addDays(day, -((toDbDate(day).getUTCDay() + 6) % 7));

/** Weighings this week (Mon–Sun) and consecutive weeks with ≥ target; the current week counts only once reached. */
export function weeklyWeighIns(dates: string[], today: string) {
  const perWeek = new Map<string, number>();
  for (const d of new Set(dates)) if (d <= today) perWeek.set(monday(d), (perWeek.get(monday(d)) ?? 0) + 1);
  const thisWeek = monday(today);
  const weighInsThisWeek = perWeek.get(thisWeek) ?? 0;
  let week = weighInsThisWeek >= WEEKLY_TARGET ? thisWeek : addDays(thisWeek, -7);
  let weeklyStreak = 0;
  while ((perWeek.get(week) ?? 0) >= WEEKLY_TARGET) { weeklyStreak++; week = addDays(week, -7); }
  return { weighInsThisWeek, weeklyTarget: WEEKLY_TARGET, weeklyStreak };
}
