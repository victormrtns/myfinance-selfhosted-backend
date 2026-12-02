import { z } from 'zod';
import { day } from '../../shared/dates.js';

const fields = {
  durationMin: z.number().int().min(1).max(600).nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
};
export const createSessionSchema = z.object({ date: day, type: z.enum(['JIU', 'GYM']), ...fields });
export const updateSessionSchema = createSessionSchema.partial();
export const rangeSchema = z.object({ from: day.optional(), to: day.optional() });
export const summaryQuery = z.object({ date: day.optional() });
export const progressQuery = z.object({ date: day.optional(), weeks: z.coerce.number().int().min(1).max(52).default(12) });
export const idParam = z.object({ id: z.string().uuid() });
