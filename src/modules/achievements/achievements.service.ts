import { prisma } from '../../shared/db/prisma.js';
import { ensureGoals } from '../goals/goals.service.js';
import { CATALOG } from './catalog.js';
import { loadFacts } from './facts.js';
import { RULES } from './rules.js';

/**
 * Runs every rule and stores the medals that are unlocked now. Idempotent and safe in parallel: the primary key
 * (user, code) plus skipDuplicates make it one row per medal. A row is never deleted or updated here, so a medal
 * stays unlocked (with its first `unlockedAt`) even when the data later falls back under the limit.
 * Repeatable medals also get one AchievementAward per month earned, under the same rules: key (user, code, period),
 * skipDuplicates, never deleted.
 */
export async function evaluate(userId: string, opts: { fresh?: boolean } = {}) {
  const facts = await loadFacts(userId, opts);
  const results = CATALOG.map((medal) => ({ medal, result: RULES[medal.code](facts) }));
  const unlocked = results.filter((r) => r.result.available && r.result.unlocked).map((r) => ({ userId, code: r.medal.code }));
  const awards = results.flatMap((r) => (r.medal.repeatable ? (r.result.periods ?? []).map((period) => ({ userId, code: r.medal.code, period })) : []));
  if (awards.length) await prisma.achievementAward.createMany({ data: awards, skipDuplicates: true });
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
  const [achieved, awards] = await Promise.all([
    prisma.achievement.findMany({ where: { userId } }),
    prisma.achievementAward.findMany({ where: { userId }, select: { code: true, seenAt: true } }),
  ]);
  const rows = new Map(achieved.map((r) => [r.code, r]));
  return results.map(({ medal, result }) => {
    const row = rows.get(medal.code), won = awards.filter((a) => a.code === medal.code);
    const hidden = !!medal.secret && !row; // a surprise: nothing about it leaves the server until it is unlocked
    return {
      code: medal.code, group: medal.group, tier: medal.tier,
      glyph: hidden ? '?' : medal.glyph, name: hidden ? '???' : medal.name, rule: hidden ? 'Medalha surpresa: desbloqueie para descobrir' : medal.rule,
      unlockedAt: row?.unlockedAt.toISOString() ?? null,
      // A month earned again and not shown yet puts the medal back in the "new medal" queue.
      seenAt: won.some((a) => !a.seenAt) ? null : row?.seenAt?.toISOString() ?? null,
      progress: hidden ? null : result.progress ?? null,
      available: result.available,
      /** Times earned: months for a repeatable medal, else 0 or 1. */
      count: medal.repeatable ? won.length : row ? 1 : 0,
      repeatable: !!medal.repeatable,
      secret: !!medal.secret,
    };
  });
}

/** Unlocked and not yet shown to the user (the "new medal" queue). */
export const listUnseen = async (userId: string) => (await listAchievements(userId)).filter((a) => a.unlockedAt && !a.seenAt);

export async function markSeen(userId: string, codes: string[]) {
  const where = { userId, code: { in: codes }, seenAt: null }, data = { seenAt: new Date() };
  const pending = (await Promise.all([prisma.achievement.findMany({ where, select: { code: true } }), prisma.achievementAward.findMany({ where, select: { code: true } })])).flat();
  await Promise.all([prisma.achievement.updateMany({ where, data }), prisma.achievementAward.updateMany({ where, data })]);
  return { seen: new Set(pending.map((r) => r.code)).size }; // medals, not rows
}
