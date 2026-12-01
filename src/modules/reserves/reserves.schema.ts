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
