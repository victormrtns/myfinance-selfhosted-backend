import { prisma } from '../../shared/db/prisma.js';
import { ensureGoals } from '../goals/goals.service.js';
import { CATALOG } from './catalog.js';
import { loadFacts } from './facts.js';
import { RULES } from './rules.js';

/**
 * Runs every rule and stores the medals that are unlocked now. Idempotent and safe in parallel: the primary key
 * (user, code) plus skipDuplicates make it one row per medal. A row is never deleted or updated here, so a medal
 * stays unlocked (with its first `unlockedAt`) even when the data later falls back under the limit.
 */
export async function evaluate(userId: string, opts: { fresh?: boolean } = {}) {
  const facts = await loadFacts(userId, opts);
  const results = CATALOG.map((medal) => ({ medal, result: RULES[medal.code](facts) }));
  const unlocked = results.filter((r) => r.result.available && r.result.unlocked).map((r) => ({ userId, code: r.medal.code }));
  if (unlocked.length) await prisma.achievement.createMany({ data: unlocked, skipDuplicates: true });
  return results;
}

// Writes of one user landing together share evaluations: one running, at most one waiting behind it.
// The waiting one starts after every write that joined it has finished, so nothing is missed.
const running = new Map<string, Promise<void>>();
const waiting = new Map<string, Promise<void>>();
export function evaluateAfterWrite(userId: string): Promise<void> {
  const queued = waiting.get(userId);
  if (queued) return queued;
  const run = (running.get(userId) ?? Promise.resolve()).then(async () => {
    waiting.delete(userId);
    await evaluate(userId);
  });
  const settled: Promise<void> = run.catch(() => {}).then(() => { if (running.get(userId) === settled) running.delete(userId); });
  waiting.set(userId, run);
  running.set(userId, settled);
  return run;
}

/** The whole shelf in catalog order. `fresh` lets the evaluation fetch quotes from the network (capped). */
export async function listAchievements(userId: string, opts: { fresh?: boolean } = {}) {
  await ensureGoals(userId);
  const results = await evaluate(userId, opts);
  const rows = new Map((await prisma.achievement.findMany({ where: { userId } })).map((r) => [r.code, r]));
  return results.map(({ medal, result }) => ({
    ...medal,
    unlockedAt: rows.get(medal.code)?.unlockedAt.toISOString() ?? null,
    seenAt: rows.get(medal.code)?.seenAt?.toISOString() ?? null,
    progress: result.progress ?? null,
    available: result.available,
  }));
}

/** Unlocked and not yet shown to the user (the "new medal" queue). */
export const listUnseen = async (userId: string) => (await listAchievements(userId)).filter((a) => a.unlockedAt && !a.seenAt);

export async function markSeen(userId: string, codes: string[]) {
  const { count } = await prisma.achievement.updateMany({ where: { userId, code: { in: codes }, seenAt: null }, data: { seenAt: new Date() } });
  return { seen: count };
}
