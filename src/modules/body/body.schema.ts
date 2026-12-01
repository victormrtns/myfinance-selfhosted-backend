import { z } from 'zod';

import { day } from '../../shared/dates.js';

export const createCheckInSchema = z.object({
  date: day,
  weightKg: z.number().positive().max(400),
  bodyFatPct: z.number().min(1).max(70).nullable().optional(),
  basalKcal: z.number().int().positive().max(10000).nullable().optional(),
  kcalTarget: z.number().int().positive().max(10000),
  notes: z.string().max(2000).nullable().optional(),
});
export const updateCheckInSchema = createCheckInSchema.partial();
export const idParam = z.object({ id: z.string().uuid() });
export const dayParam = z.object({ date: day });
export const weighInBodySchema = z.object({
  weightKg: z.number().min(30).max(300),
  fasting: z.boolean().optional(),
  note: z.string().max(500).nullable().optional(),
});
export const weighInRangeSchema = z.object({ from: day.optional(), to: day.optional() });
