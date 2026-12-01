import type { Category } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { NotFoundError } from '../../shared/errors/index.js';
import type { z } from 'zod';
import type { createCategorySchema, updateCategorySchema } from './categories.schema.js';

const DEFAULTS = {
  EXPENSE: ['Alimentação', 'Mercado', 'Moradia', 'Transporte', 'Saúde', 'Lazer', 'Assinaturas', 'Educação', 'Compras', 'Outros'],
  INCOME: ['Salário', 'Freela', 'Rendimentos', 'Outros'],
} as const;

// Distinct colours that read on a light background; incomes are greens/teals.
const PALETTE = {
  EXPENSE: ['#A50F25', '#D97706', '#2563EB', '#7C3AED', '#DB2777', '#0891B2', '#EA580C', '#475569', '#65A30D', '#9333EA'],
  INCOME: ['#059669', '#0D9488', '#15803D', '#0F766E'],
} as const;

const toDto = (c: Category) => ({ id: c.id, name: c.name, kind: c.kind, color: c.color, archived: c.archived });

/** Seeds the defaults while the user has no category at all (categories are archived, never deleted). */
async function ensureCategories(userId: string) {
  if (await prisma.category.count({ where: { userId } })) return;
  const data = Object.entries(DEFAULTS).flatMap(([kind, names]) => names.map((name, i) => ({ userId, kind: kind as 'INCOME' | 'EXPENSE', name, color: PALETTE[kind as 'INCOME' | 'EXPENSE'][i] })));
  await prisma.category.createMany({ data, skipDuplicates: true }); // parallel first reads collide on the unique key
}

export async function listCategories(userId: string, kind?: 'INCOME' | 'EXPENSE') {
  await ensureCategories(userId);
  const rows = await prisma.category.findMany({ where: { userId, ...(kind && { kind }) }, orderBy: [{ kind: 'asc' }, { name: 'asc' }] });
  return rows.map(toDto);
}

export async function getCategory(userId: string, id: string) {
  const c = await prisma.category.findFirst({ where: { id, userId } });
  if (!c) throw new NotFoundError('Category');
  return c;
}

export async function createCategory(userId: string, input: z.infer<typeof createCategorySchema>) {
  await ensureCategories(userId); // otherwise a first custom category would block the seed
  return toDto(await prisma.category.create({ data: { userId, ...input } }));
}

export async function updateCategory(userId: string, id: string, input: z.infer<typeof updateCategorySchema>) {
  await getCategory(userId, id);
  return toDto(await prisma.category.update({ where: { id }, data: input }));
}
