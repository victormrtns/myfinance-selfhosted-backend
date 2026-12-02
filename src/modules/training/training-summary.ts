import { addDays, weekStart } from '../../shared/dates.js';

export type TrainingKind = 'JIU' | 'GYM';
export type Session = { date: string; type: TrainingKind };

export const TRAINING_TARGET = 150;
export const WEEKLY_TARGET = 3;

/** Counts for the year/month/week (Mon–Sun) of `date` and weekly streaks (≥3 sessions, both types summed), as of `date`. */
export function trainingSummary(sessions: Session[], date: string) {
  const zero = () => ({ JIU: 0, GYM: 0 });
  const year = zero(), month = zero(), week = zero();
  const thisWeek = weekStart(date);
  const perWeek = new Map<string, number>();
  for (const s of sessions) {
    if (s.date > date) continue;
    if (s.date.slice(0, 4) === date.slice(0, 4)) year[s.type]++;
    if (s.date.slice(0, 7) === date.slice(0, 7)) month[s.type]++;
    const w = weekStart(s.date);
    if (w === thisWeek) week[s.type]++;
    perWeek.set(w, (perWeek.get(w) ?? 0) + 1);
  }
  const hit = (w: string) => (perWeek.get(w) ?? 0) >= WEEKLY_TARGET;

  let w = hit(thisWeek) ? thisWeek : addDays(thisWeek, -7);
  let weeklyStreak = 0;
  while (hit(w)) { weeklyStreak++; w = addDays(w, -7); }

  let bestWeeklyStreak = 0;
  for (const start of perWeek.keys()) {
    if (!hit(start) || hit(addDays(start, -7))) continue; // only walk from the first week of each run
    let n = 0;
    for (let x = start; hit(x); x = addDays(x, 7)) n++;
    bestWeeklyStreak = Math.max(bestWeeklyStreak, n);
  }
  return { year, month, week, target: TRAINING_TARGET, weeklyStreak, bestWeeklyStreak };
}
