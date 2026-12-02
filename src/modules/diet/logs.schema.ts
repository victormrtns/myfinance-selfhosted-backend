import { z } from 'zod';
import { day, month } from '../../shared/dates.js';

export const MEALS = ['CAFE', 'ALMOCO', 'LANCHE', 'JANTAR', 'CEIA'] as const;
export const mealEnum = z.enum(MEALS);
export { day };

const amount = {
  grams: z.number().positive().max(5000).optional(),
  quantity: z.number().positive().max(100).optional(),
};
const exactlyOne = (v: { grams?: number; quantity?: number }) => (v.grams === undefined) !== (v.quantity === undefined);

export const createLogSchema = z.object({ date: day, meal: mealEnum, foodId: z.string().uuid(), ...amount })
  .refine(exactlyOne, 'Informe grams ou quantity (apenas um)');
export const updateLogSchema = z.object({ meal: mealEnum.optional(), ...amount })
  .refine((v) => !(v.grams !== undefined && v.quantity !== undefined), 'Informe grams ou quantity (apenas um)');
export const settingsSchema = z.object({ marginPct: z.number().min(0).max(30) });
export const monthQuery = z.object({ month: month.optional() });
export const historyQuery = z.object({ date: day.optional(), weeks: z.coerce.number().int().min(1).max(52).default(12) });
