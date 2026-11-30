import { z } from 'zod';

export const createFoodSchema = z.object({
  name: z.string().trim().min(1).max(120),
  kcal100g: z.number().min(0).max(1000),
  protein100g: z.number().min(0).max(100),
  carbs100g: z.number().min(0).max(100),
  fat100g: z.number().min(0).max(100),
  unitName: z.string().trim().min(1).max(40).nullable().optional(),
  unitGrams: z.number().positive().max(2000).nullable().optional(),
});
export const updateFoodSchema = createFoodSchema.partial();
export const searchQuery = z.object({
  q: z.string().max(80).default(''),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
