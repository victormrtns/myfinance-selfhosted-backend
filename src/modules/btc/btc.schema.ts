import { z } from 'zod';
import { day } from '../../shared/dates.js';

export const entrySchema = z.object({
  date: day,
  sats: z.number().int().refine((n) => n !== 0, 'Informe os sats').refine((n) => Math.abs(n) <= 2_100_000_000_000_000, 'Valor inválido'),
  note: z.string().trim().max(500).nullable().optional(),
  /** R$ paid, purchases only. Optional: a purchase without it is valued at the current quote. */
  brlPaid: z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'Valor inválido').refine((v) => Number(v) > 0, 'Valor inválido')).nullable().optional(),
}).refine((e) => e.brlPaid == null || e.sats > 0, { message: 'Venda não tem R$ pago', path: ['brlPaid'] });
export const idParam = z.object({ id: z.string().uuid() });
