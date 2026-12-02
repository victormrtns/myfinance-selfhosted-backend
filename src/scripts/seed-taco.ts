import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { prisma } from '../shared/db/prisma.js';
import { normalizeSearch } from '../shared/text.js';
import { parseTacoCsv } from './parse-taco.js';
import { TACO_UNITS, TACO_NUTRIENT_OVERRIDES } from './taco-units.js';

const rows = parseTacoCsv(readFileSync(new URL('../../prisma/seed/taco.csv', import.meta.url), 'utf8'));
for (const r of rows) {
  const data = { ...r, source: 'TACO' as const, searchName: normalizeSearch(r.name), ...TACO_UNITS[r.tacoId], ...TACO_NUTRIENT_OVERRIDES[r.tacoId] };
  await prisma.food.upsert({ where: { tacoId: r.tacoId }, update: data, create: data });
}
console.log(`TACO: ${rows.length} foods upserted`);
await prisma.$disconnect();
