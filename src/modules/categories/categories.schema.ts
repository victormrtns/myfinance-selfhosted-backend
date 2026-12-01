import { z } from 'zod';

const color = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Use #RRGGBB');
export const categoryKind = z.enum(['INCOME', 'EXPENSE']);
export const createCategorySchema = z.object({ name: z.string().trim().min(1).max(40), kind: categoryKind, color: color.optional() });
export const updateCategorySchema = z.object({ name: z.string().trim().min(1).max(40), color, archived: z.boolean() }).partial();
export const listCategoriesQuery = z.object({ kind: categoryKind.optional() });
