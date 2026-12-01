import { z } from 'zod';
import { day } from '../../shared/dates.js';

export const entrySchema = z.object({
  date: day,
  sats: z.number().int().refine((n) => n !== 0, 'Informe os sats').refine((n) => Math.abs(n) <= 2_100_000_000_000_000, 'Valor inválido'),
  note: z.string().trim().max(500).nullable().optional(),
});
export const idParam = z.object({ id: z.string().uuid() });
