const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
});

export const todayLocal = (now: Date = new Date()): string => fmt.format(now);

export const toDbDate = (day: string): Date => new Date(`${day}T00:00:00Z`);

export const fromDbDate = (d: Date): string => d.toISOString().slice(0, 10);

export const addDays = (day: string, n: number): string => {
  const d = toDbDate(day);
  d.setUTCDate(d.getUTCDate() + n);
  return fromDbDate(d);
};

export const monthKey = (day: string): string => day.slice(0, 7);

export const daysInRange = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};
