import { z } from 'zod';

export const MEALS = ['CAFE', 'ALMOCO', 'LANCHE', 'JANTAR', 'CEIA'] as const;
export const mealEnum = z.enum(MEALS);
export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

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
export const monthQuery = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() });
