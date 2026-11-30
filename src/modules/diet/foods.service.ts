import type { Food } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { NotFoundError } from '../../shared/errors/index.js';
import { normalizeSearch } from '../../shared/text.js';
import type { z } from 'zod';
import type { createFoodSchema, updateFoodSchema } from './foods.schema.js';

export const toFoodDto = (f: Food) => ({
  id: f.id, name: f.name, source: f.source, category: f.category,
  kcal100g: f.kcal100g, protein100g: f.protein100g, carbs100g: f.carbs100g, fat100g: f.fat100g,
  unitName: f.unitName, unitGrams: f.unitGrams,
});

const visible = (userId: string) => ({ OR: [{ source: 'TACO' as const }, { userId }] });

export async function searchFoods(userId: string, q: string, limit: number) {
  const words = normalizeSearch(q).split(/[\s,]+/).filter(Boolean);
  const usage = await prisma.foodLog.groupBy({
    by: ['foodId'], where: { userId, foodId: { not: null } }, _count: { _all: true }, _max: { createdAt: true },
  });
  const uses = new Map(usage.map((u) => [u.foodId!, u._count._all]));

  if (!words.length) {
    const recentIds = [...usage].sort((a, b) => +b._max.createdAt! - +a._max.createdAt!).slice(0, limit).map((u) => u.foodId!);
    const recent = await prisma.food.findMany({ where: { id: { in: recentIds } } });
    const ordered = recentIds.map((id) => recent.find((f) => f.id === id)).filter((f): f is Food => !!f);
    const custom = await prisma.food.findMany({ where: { userId }, orderBy: { name: 'asc' }, take: limit });
    const merged = [...ordered, ...custom.filter((c) => !recentIds.includes(c.id))].slice(0, limit);
    return merged.map(toFoodDto);
  }

  const rows = await prisma.food.findMany({
    where: { AND: [visible(userId), ...words.map((w) => ({ searchName: { contains: w } }))] },
    take: 200,
  });
  return rows
    .sort((a, b) =>
      (uses.get(b.id) ?? 0) - (uses.get(a.id) ?? 0)
      || (a.source === 'CUSTOM' ? -1 : 0) - (b.source === 'CUSTOM' ? -1 : 0)
      || a.name.length - b.name.length)
    .slice(0, limit)
    .map(toFoodDto);
}

export async function getUsableFood(userId: string, foodId: string): Promise<Food> {
  const f = await prisma.food.findFirst({ where: { id: foodId, ...visible(userId) } });
  if (!f) throw new NotFoundError('Food');
  return f;
}

const ownCustom = async (userId: string, id: string) => {
  const f = await prisma.food.findFirst({ where: { id, userId, source: 'CUSTOM' } });
  if (!f) throw new NotFoundError('Food');
  return f;
};

export async function createFood(userId: string, input: z.infer<typeof createFoodSchema>) {
  return toFoodDto(await prisma.food.create({
    data: { ...input, userId, source: 'CUSTOM', searchName: normalizeSearch(input.name) },
  }));
}

export async function updateFood(userId: string, id: string, input: z.infer<typeof updateFoodSchema>) {
  await ownCustom(userId, id);
  return toFoodDto(await prisma.food.update({
    where: { id }, data: { ...input, ...(input.name && { searchName: normalizeSearch(input.name) }) },
  }));
}

export async function deleteFood(userId: string, id: string) {
  await ownCustom(userId, id);
  await prisma.food.delete({ where: { id } });
}
