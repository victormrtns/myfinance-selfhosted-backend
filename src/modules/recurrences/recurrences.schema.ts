import { z } from 'zod';
import { day } from '../../shared/dates.js';
import { money } from '../reserves/reserves.schema.js';

const uuid = z.string().uuid();
const description = z.string().trim().min(1).max(120);
const note = z.string().trim().max(300).nullable().optional();

export const createRecurrenceSchema = z.object({
  accountId: uuid.optional(), // exactly one of accountId / cardId (EXPENSE on a card = purchase)
  cardId: uuid.optional(),
  kind: z.enum(['INCOME', 'EXPENSE']),
  amount: money,
  description,
  categoryId: uuid.nullable().optional(),
  note,
  frequency: z.enum(['MONTHLY', 'WEEKLY']),
  startDate: day.optional(), // default today; a monthly rule repeats on this day (31 → last day of short months)
  endDate: day.nullable().optional(),
}).superRefine((r, ctx) => {
  if (!r.accountId === !r.cardId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['accountId'], message: 'Informe a conta ou o cartão' });
  if (r.endDate && r.startDate && r.endDate < r.startDate) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['endDate'], message: 'O fim vem antes do início' });
});
export const updateRecurrenceSchema = z.object({ amount: money, description, categoryId: uuid.nullable(), note, paused: z.boolean() }).partial();
export const recurrenceParam = z.object({ id: uuid });
