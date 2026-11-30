import { z } from 'zod';

export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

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
