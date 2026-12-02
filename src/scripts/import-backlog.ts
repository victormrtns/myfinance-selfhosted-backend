import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { prisma } from '../shared/db/prisma.js';
import { toDbDate } from '../shared/dates.js';
import { parseBacklog } from './parse-backlog.js';
import type { Prisma } from '../generated/prisma/client.js';

const file = process.argv[2] ?? 'docs/backlog/2026-11-30-backlog.md';
const { sprints, tasks } = parseBacklog(readFileSync(file, 'utf8'), 2026);

const ids = new Map<number, string>();
for (const s of sprints) {
  const row = await prisma.sprint.upsert({
    where: { number: s.number },
    update: { name: s.name, startDate: toDbDate(s.startDate), endDate: toDbDate(s.endDate) },
    create: { ...s, startDate: toDbDate(s.startDate), endDate: toDbDate(s.endDate), status: s.number === 1 ? 'ACTIVE' : 'PLANNED' },
  });
  ids.set(s.number, row.id);
}

let order = 0;
for (const t of tasks) {
  const { code, sprintNumber, acceptance, ...rest } = t;
  const existing = await prisma.task.findUnique({ where: { code } });
  if (existing) continue; // idempotent: never overwrite board edits
  await prisma.task.create({
    data: {
      ...rest, code, order: ++order, acceptance: acceptance as Prisma.InputJsonValue,
      sprintId: ids.get(sprintNumber) ?? null,
      status: sprintNumber === 1 ? 'TODO' : 'BACKLOG',
    },
  });
}
console.log(`Board: ${sprints.length} sprints, ${tasks.length} tasks in file (existing codes skipped)`);
await prisma.$disconnect();
