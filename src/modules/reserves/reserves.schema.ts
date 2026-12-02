import { z } from 'zod';
import { day } from '../../shared/dates.js';

export const money = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'Use 1234.56').refine((v) => Number(v) > 0, 'O valor deve ser maior que zero');
export const createMoveSchema = z.object({
  date: day,
  kind: z.enum(['DEPOSIT', 'WITHDRAW']),
  amount: money,
  note: z.string().trim().max(300).nullable().optional(),
  accountId: z.string().uuid().nullable().optional(),
});
export const reserveParam = z.object({ id: z.string().uuid() });
export const moveParam = z.object({ id: z.string().uuid(), moveId: z.string().uuid() });

export const fxBuySchema = z.object({
  date: day,
  eurAmount: money,
  brlAmount: money,
  source: z.enum(['BRL_RESERVE', 'EXTERNAL']),
  fromReserveId: z.string().uuid().nullable().optional(),
  accountId: z.string().uuid().nullable().optional(),
  note: z.string().trim().max(300).nullable().optional(),
}).superRefine((b, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
  if (b.source === 'BRL_RESERVE' && !b.fromReserveId) issue('fromReserveId', 'Informe a reserva em reais');
  if (b.source === 'BRL_RESERVE' && b.accountId) issue('accountId', 'Compra com a reserva não sai de conta');
  if (b.source === 'EXTERNAL' && b.fromReserveId) issue('fromReserveId', 'Só quando a origem é a reserva em reais');
});
