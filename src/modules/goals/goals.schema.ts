import { z } from 'zod';
import { day } from '../../shared/dates.js';

const value = z.number().finite().min(-1e13).max(1e13);
const fields = {
  title: z.string().trim().min(1).max(80),
  target: z.number().finite().nonnegative().max(1e13),
  unit: z.string().trim().min(1).max(20),
  startDate: day,
  deadline: day,
  deadlineMax: day.nullable(),
  startValue: value,
  aggregation: z.enum(['SUM', 'LAST']),
};

export const createGoalSchema = z.object({
  ...fields,
  startDate: day.optional(),
  deadlineMax: day.nullable().optional(),
  startValue: value.default(0),
  aggregation: fields.aggregation.default('SUM'),
});
export const updateGoalSchema = z.object(fields).partial();
export const entrySchema = z.object({ date: day, value, note: z.string().trim().max(500).nullable().optional() });
export const settingsSchema = z.object({ spainDate: day });
export const idParam = z.object({ id: z.string().uuid() });
export const entryParam = z.object({ id: z.string().uuid(), entryId: z.string().uuid() });
