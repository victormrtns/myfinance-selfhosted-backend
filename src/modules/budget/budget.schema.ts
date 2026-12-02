import { z } from 'zod';
import { month } from '../../shared/dates.js';
import { money } from '../reserves/reserves.schema.js';

export const monthQuery = z.object({ month: month.optional() });
export const monthParam = z.object({ month });
export const putBudgetSchema = z.object({
  limit: money.nullable(),
  lines: z.array(z.object({ categoryId: z.string().uuid(), amount: money })).max(100)
    .refine((ls) => new Set(ls.map((l) => l.categoryId)).size === ls.length, 'Categoria repetida'),
});
