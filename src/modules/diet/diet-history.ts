import { addDays, monthKey, weekStart } from '../../shared/dates.js';
import { dayQualifies, dayStatus, type DayFacts } from './day-status.js';

const monthEnd = (m: string) => addDays(`${monthKey(addDays(`${m}-01`, 31))}-01`, -1);
const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null);

/** First day facts must cover: the 1st of the oldest month touched by the window. */
export const historyFrom = (date: string, weeks: number) => `${monthKey(addDays(weekStart(date), -7 * (weeks - 1)))}-01`;

/** Weekly/monthly diet history. `facts` cover historyFrom(date, weeks)..date. */
export function dietHistory(
  facts: (DayFacts & { protein?: number })[], today: string, marginPct: number, date: string, weeks: number,
) {
  const rows = facts.filter((f) => f.date <= date).map((f) => ({ ...f, status: dayStatus(f, today, marginPct) }));
  const pct = (xs: { status: string }[]) => {
    const closed = xs.filter((x) => x.status === 'IN' || x.status === 'OUT');
    return closed.length ? Math.round((closed.filter((x) => x.status === 'IN').length / closed.length) * 100) : null;
  };
  const first = addDays(weekStart(date), -7 * (weeks - 1));

  const weekRows = Array.from({ length: weeks }, (_, i) => {
    const start = addDays(first, 7 * i), end = addDays(start, 6);
    const days = rows.filter((r) => r.date >= start && r.date <= end);
    const logged = days.filter((r) => r.mealsLogged > 0 || r.kcal > 0);
    return {
      start,
      avgKcal: avg(logged.map((r) => r.kcal)),
      avgProtein: avg(logged.map((r) => r.protein ?? 0)),
      kcalTarget: days.map((r) => r.kcalTarget).filter((t) => t !== null).at(-1) ?? null,
      dietPct: pct(days),
    };
  });

  // Streak logic as streakOf: a run carries across month borders; today in progress never breaks it.
  const bestByMonth = new Map<string, number>();
  let run = 0;
  for (const r of rows) {
    const ok = dayQualifies(r, marginPct);
    if (!(r.date === today && !ok)) run = ok ? run + 1 : 0;
    const m = monthKey(r.date);
    bestByMonth.set(m, Math.max(bestByMonth.get(m) ?? 0, run));
  }
  const months: { month: string; dietPct: number | null; bestStreak: number; daysOut: number }[] = [];
  for (let m = monthKey(first); m <= monthKey(addDays(first, 7 * weeks - 1)); m = monthKey(addDays(monthEnd(m), 1))) {
    const days = rows.filter((r) => monthKey(r.date) === m);
    months.push({ month: m, dietPct: pct(days), bestStreak: bestByMonth.get(m) ?? 0, daysOut: days.filter((d) => d.status === 'OUT').length });
  }

  // Strict comparison: the earliest week wins ties.
  const withPct = weekRows.filter((w) => w.dietPct !== null);
  const pick = (better: (a: number, b: number) => boolean) =>
    withPct.reduce<(typeof weekRows)[number] | null>((b, w) => (!b || better(w.dietPct!, b.dietPct!) ? w : b), null);
  const brief = (w: (typeof weekRows)[number] | null) => w && { start: w.start, dietPct: w.dietPct! };
  return { weeks: weekRows, months, best: brief(pick((a, b) => a > b)), worst: brief(pick((a, b) => a < b)) };
}
