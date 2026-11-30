export type DayStatus = 'IN' | 'OUT' | 'IN_PROGRESS' | 'NO_TARGET' | 'FUTURE';
export type DayFacts = { date: string; mealsLogged: number; kcal: number; kcalTarget: number | null };

export const MIN_MEALS = 2;

export function dayQualifies(f: DayFacts, marginPct: number): boolean {
  if (f.kcalTarget === null || f.mealsLogged < MIN_MEALS) return false;
  return f.kcal <= f.kcalTarget * (1 + marginPct / 100);
}

export function dayStatus(f: DayFacts, today: string, marginPct: number): DayStatus {
  if (f.date > today) return 'FUTURE';
  if (f.date === today) return 'IN_PROGRESS';
  if (f.kcalTarget === null) return 'NO_TARGET';
  return dayQualifies(f, marginPct) ? 'IN' : 'OUT';
}

export function streakOf(days: DayFacts[], today: string, marginPct: number) {
  const sorted = [...days].filter((x) => x.date <= today).sort((a, b) => a.date.localeCompare(b.date));
  let record = 0;
  let run = 0;
  for (const x of sorted) {
    const ok = dayQualifies(x, marginPct);
    if (x.date === today && !ok) continue; // today in progress never breaks the run
    run = ok ? run + 1 : 0;
    record = Math.max(record, run);
  }
  return { current: run, record };
}

export function monthPct(days: DayFacts[], today: string, marginPct: number): number | null {
  const closed = days.filter((x) => x.date < today && x.kcalTarget !== null);
  if (!closed.length) return null;
  const inDays = closed.filter((x) => dayQualifies(x, marginPct)).length;
  return Math.round((inDays / closed.length) * 100);
}
