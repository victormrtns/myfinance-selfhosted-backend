import { z } from 'zod';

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

/** Monday of the Mon–Sun week holding `day`. */
export const weekStart = (day: string): string => addDays(day, -((toDbDate(day).getUTCDay() + 6) % 7));

export const monthKey = (day: string): string => day.slice(0, 7);

export const daysInRange = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};

// Real calendar day: rejects 2026-13-45 and 2026-02-30 (JS Date would roll them over).
export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && fromDbDate(toDbDate(s)) === s, 'Data inválida');
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
