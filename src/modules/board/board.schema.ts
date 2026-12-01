import { z } from 'zod';
import { day } from '../../shared/dates.js';

export const difficulty = z.enum(['FACIL', 'MEDIO', 'DIFICIL']);
export const priority = z.enum(['BAIXA', 'MEDIA', 'ALTA', 'CRITICA']);
export const status = z.enum(['BACKLOG', 'TODO', 'DOING', 'REVIEW', 'DONE']);
const acceptance = z.array(z.object({ text: z.string().min(1).max(300), done: z.boolean() })).max(30);

export const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(10000).default(''),
  epic: z.string().trim().min(1).max(60),
  difficulty, priority,
  status: status.default('BACKLOG'),
  sprintId: z.string().uuid().nullable().optional(),
  order: z.number().optional(),
  acceptance: acceptance.default([]),
});
export const updateTaskSchema = createTaskSchema.partial();
export const commentSchema = z.object({ body: z.string().trim().min(1).max(5000) });
export const createSprintSchema = z.object({
  number: z.number().int().positive(), name: z.string().trim().min(1).max(120),
  goal: z.string().max(500).nullable().optional(), startDate: day, endDate: day,
}).refine((s) => s.startDate <= s.endDate, { message: 'endDate antes de startDate', path: ['endDate'] });
export const updateSprintSchema = z.object({
  name: z.string().trim().min(1).max(120), goal: z.string().max(500).nullable(), startDate: day, endDate: day,
}).partial();
export const tokenSchema = z.object({ label: z.string().trim().min(1).max(60) });
export const listQuery = z.object({ sprintId: z.string().uuid().optional() });
