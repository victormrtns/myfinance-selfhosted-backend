import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { BadRequestError } from '../../shared/errors/index.js';
import { monthKey, todayLocal } from '../../shared/dates.js';
import { bookingAccount, bookingMonth } from '../transactions/booking.js';
import { listCategories } from '../categories/categories.service.js';
import { bestBudgetStreak, budgetFor, budgetStreak, closedMonths, spentByCategory, status, type BudgetDef, type Expense } from './budget.js';
import type { Money } from '../accounts/balance.js';
import type { z } from 'zod';
import type { putBudgetSchema } from './budget.schema.js';

// ponytail: reads every budget and every expense of the user (single user, a few thousand rows); add a date floor if it grows.
export async function loadBudgetData(userId: string): Promise<{ defs: BudgetDef[]; expenses: Expense[] }> {
  const [months, lines, rows] = await Promise.all([
    prisma.budgetMonth.findMany({ where: { userId }, orderBy: { month: 'asc' } }),
    prisma.budgetLine.findMany({ where: { userId } }),
    prisma.transaction.findMany({ where: { userId, kind: 'EXPENSE' }, select: { date: true, amount: true, categoryId: true, invoiceMonth: true, account: { select: bookingAccount } } }),
  ]);
  return {
    defs: months.map((m) => ({ month: m.month, limit: m.limit, lines: lines.filter((l) => l.month === m.month) })),
    expenses: rows.map((e) => ({ month: bookingMonth(e), categoryId: e.categoryId, amount: e.amount })),
  };
}

const pct = (spent: Prisma.Decimal, budget: Money) => spent.div(budget).toDecimalPlaces(4).toNumber();

export async function getBudget(userId: string, month = monthKey(todayLocal()), today = todayLocal()) {
  const [{ defs, expenses }, cats] = await Promise.all([loadBudgetData(userId), listCategories(userId, 'EXPENSE')]);
  const b = budgetFor(defs, month);
  const spent = spentByCategory(expenses, month);
  const of = (id: string | null) => spent.get(id) ?? new Prisma.Decimal(0);
  const sum = [...spent.values()].reduce((s, v) => s.plus(v), new Prisma.Decimal(0));
  const lines = cats
    .filter((c) => !c.archived || spent.has(c.id) || b?.lines.some((l) => l.categoryId === c.id))
    .map((c) => {
      const amount = b?.lines.find((l) => l.categoryId === c.id)?.amount ?? null;
      return {
        categoryId: c.id, name: c.name, color: c.color, amount: amount === null ? null : new Prisma.Decimal(amount).toFixed(2), spent: of(c.id).toFixed(2),
        pct: amount === null ? null : pct(of(c.id), amount), status: amount === null ? null : status(of(c.id), amount),
      };
    })
    .sort((x, y) => (y.pct ?? -1) - (x.pct ?? -1) || Number(y.spent) - Number(x.spent));
  const closed = closedMonths(defs, expenses, today);
  const last = closed.at(-1);
  return {
    month,
    /** The month whose budget is copied into this one (null = its own, or no budget at all). */
    inheritedFrom: b && b.month !== month ? b.month : null,
    limit: b?.limit == null ? null : new Prisma.Decimal(b.limit).toFixed(2),
    spent: sum.toFixed(2),
    pct: b?.limit == null ? null : pct(sum, b.limit),
    status: b?.limit == null ? null : status(sum, b.limit),
    uncategorized: of(null).toFixed(2),
    lines,
    budgetStreak: budgetStreak(closed),
    bestBudgetStreak: bestBudgetStreak(closed),
    lastClosed: last ? { month: last.month, within: last.within } : null,
  };
}

/** Replaces the month's budget (cap + every category line). Serialized per user. */
export async function putBudget(userId: string, month: string, input: z.infer<typeof putBudgetSchema>) {
  const ids = input.lines.map((l) => l.categoryId);
  const ok = await prisma.category.count({ where: { userId, kind: 'EXPENSE', id: { in: ids } } });
  if (ok !== ids.length) throw new BadRequestError('Orçamento só para categorias de despesa');
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
    await tx.budgetMonth.upsert({ where: { userId_month: { userId, month } }, create: { userId, month, limit: input.limit }, update: { limit: input.limit } });
    await tx.budgetLine.deleteMany({ where: { userId, month } });
    await tx.budgetLine.createMany({ data: input.lines.map((l) => ({ userId, month, ...l })) });
  });
  return getBudget(userId, month);
}
