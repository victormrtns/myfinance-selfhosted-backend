import { z } from 'zod';
import { day, month, todayLocal } from '../../shared/dates.js';
import { money } from '../reserves/reserves.schema.js';

const amount = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'Use 1234.56'); // zero allowed
const dayOfMonth = z.number().int().min(1).max(31);
const uuid = z.string().uuid();
// Keeps the invoice chain short: nobody browses invoices a century away.
const invoiceMonth = month.refine((m) => Math.abs(Number(m.slice(0, 4)) - Number(todayLocal().slice(0, 4))) <= 20, 'Mês fora do intervalo');

export const createCardSchema = z.object({
  name: z.string().trim().min(1).max(60),
  closingDay: dayOfMonth,
  dueDay: dayOfMonth,
  limit: money.nullable().optional(),
  initialDebt: amount.default('0'),
});
export const updateCardSchema = z.object({
  name: z.string().trim().min(1).max(60), closingDay: dayOfMonth, dueDay: dayOfMonth, limit: money.nullable(), initialDebt: amount, archived: z.boolean(),
}).partial();
export const cardParam = z.object({ id: uuid });
export const invoiceParam = z.object({ id: uuid, month: invoiceMonth });
export const invoicesQuery = z.object({ from: invoiceMonth.optional(), to: invoiceMonth.optional() })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { path: ['to'], message: 'to deve ser depois de from' });
export const paymentSchema = z.object({
  fromAccountId: uuid,
  amount: money,
  date: day,
  note: z.string().trim().max(300).nullable().optional(),
});
