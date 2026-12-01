import { buildApp } from '../src/app.js';
import { prisma } from '../src/shared/db/prisma.js';
import { clearKnownUsers } from '../src/modules/auth/auth.plugin.js';

// Fake Firebase: the token string is "test:<email>"
export const verifyIdToken = async (token: string) => {
  if (!token.startsWith('test:')) throw new Error('bad token');
  const email = token.slice(5);
  return { uid: `uid-${email}`, email };
};

export const buildTestApp = () => buildApp({ verifyIdToken });

export const authHeader = (email = 'owner@example.com') => ({ authorization: `Bearer test:${email}` });
export const botHeader = (raw: string) => ({ authorization: `Bearer ${raw}` });

export async function resetDb() {
  await prisma.$executeRawUnsafe(
    'TRUNCATE btc_entries, quotes, transactions, categories, accounts, reserve_moves, reserves, goal_entries, goals, user_settings, task_comments, tasks, sprints, automation_tokens, food_logs, diet_settings, body_check_ins RESTART IDENTITY CASCADE',
  );
  // Not TRUNCATE ... users CASCADE: that would also wipe the seeded TACO rows in `foods`.
  await prisma.food.deleteMany({ where: { source: 'CUSTOM' } });
  await prisma.user.deleteMany();
  clearKnownUsers();
}
