import { z } from 'zod';
import { day, month } from '../../shared/dates.js';
import { money } from '../reserves/reserves.schema.js';

const description = z.string().trim().min(1).max(120);
const note = z.string().trim().max(300).nullable().optional();
const uuid = z.string().uuid();

export const createTxSchema = z.object({
  accountId: uuid.optional(), // exactly one of accountId / cardId
  cardId: uuid.optional(), // EXPENSE = purchase, INCOME = refund/credit on the card
  kind: z.enum(['INCOME', 'EXPENSE', 'RESERVE']),
  amount: money,
  date: day,
  description: description.optional(), // RESERVE defaults to the reserve's name
  categoryId: uuid.nullable().optional(),
  note,
  reserveId: uuid.optional(),
  reserveKind: z.enum(['DEPOSIT', 'WITHDRAW']).optional(),
}).superRefine((t, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
  if (!t.accountId === !t.cardId) issue('accountId', 'Informe a conta ou o cartão');
  if (t.kind === 'RESERVE') {
    if (!t.reserveId) issue('reserveId', 'Obrigatório para reserva');
    if (!t.reserveKind) issue('reserveKind', 'Obrigatório para reserva');
    if (t.categoryId) issue('categoryId', 'Reserva não tem categoria');
    if (t.cardId) issue('cardId', 'Reserva sai de uma conta');
  } else {
    if (!t.description) issue('description', 'Obrigatório');
    if (t.reserveId || t.reserveKind) issue('reserveId', 'Só para reserva');
  }
});
export const updateTxSchema = z.object({
  accountId: uuid, cardId: uuid, kind: z.enum(['INCOME', 'EXPENSE']), amount: money, date: day, description, categoryId: uuid.nullable(), note,
}).partial().refine((t) => !(t.accountId && t.cardId), { path: ['accountId'], message: 'Informe a conta ou o cartão' });
export const listTxQuery = z.object({
  month: month.optional(), accountId: uuid.optional(), cardId: uuid.optional(), categoryId: uuid.optional(),
  kind: z.enum(['INCOME', 'EXPENSE', 'RESERVE', 'CARD_PAYMENT']).optional(),
});
export const summaryQuery = z.object({ month: month.optional() });
