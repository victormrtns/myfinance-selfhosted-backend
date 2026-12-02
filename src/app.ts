import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { env, isProduction } from './shared/config/env.js';
import { errorHandler } from './shared/errors/error-handler.js';
import { authPlugin, type VerifyIdToken } from './modules/auth/auth.plugin.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { bodyRoutes } from './modules/body/body.routes.js';
import { foodRoutes } from './modules/diet/foods.routes.js';
import { logRoutes } from './modules/diet/logs.routes.js';
import { boardRoutes } from './modules/board/board.routes.js';
import { goalRoutes } from './modules/goals/goals.routes.js';
import { reserveRoutes } from './modules/reserves/reserves.routes.js';
import { accountRoutes } from './modules/accounts/accounts.routes.js';
import { categoryRoutes } from './modules/categories/categories.routes.js';
import { transactionRoutes } from './modules/transactions/transactions.routes.js';
import { cardRoutes } from './modules/cards/cards.routes.js';
import { quoteRoutes } from './modules/quotes/quotes.routes.js';
import { btcRoutes } from './modules/btc/btc.routes.js';
import { contributionRoutes } from './modules/contributions/contributions.routes.js';
import { trainingRoutes } from './modules/training/training.routes.js';
import { budgetRoutes } from './modules/budget/budget.routes.js';
import { recurrenceRoutes } from './modules/recurrences/recurrences.routes.js';
import { portfolioRoutes } from './modules/portfolio/portfolio.routes.js';
import { reportRoutes } from './modules/reports/reports.routes.js';
import { privacyRoutes } from './modules/privacy/privacy.routes.js';
import { achievementHooks, achievementRoutes } from './modules/achievements/achievements.routes.js';

export const API_VERSION = '2027.1';

const firebaseVerifier: VerifyIdToken = async (token) => {
  const { getFirebaseAuth } = await import('./shared/config/firebase.js');
  return getFirebaseAuth().verifyIdToken(token);
};

// QA-01: local browser tests can't do Google login, so `Bearer e2e` stands in for the allowed user.
// Read from process.env on each buildApp() call, so a test can prove production refuses it.
const e2eVerifier: VerifyIdToken = async (token) => {
  if (token !== 'e2e') throw new Error('bad token');
  return { uid: 'e2e', email: env.AUTH_ALLOWED_EMAILS[0] };
};
function pickVerifier(injected?: VerifyIdToken): VerifyIdToken {
  if (process.env.E2E_FAKE_AUTH !== '1') return injected ?? firebaseVerifier;
  if (process.env.NODE_ENV === 'production') throw new Error('E2E_FAKE_AUTH is not allowed in production');
  return e2eVerifier;
}

export async function buildApp(deps: { verifyIdToken?: VerifyIdToken } = {}): Promise<FastifyInstance> {
  const verifyIdToken = pickVerifier(deps.verifyIdToken);
  const app = Fastify({ logger: env.NODE_ENV === 'test' ? false : { level: isProduction ? 'info' : 'debug' }, trustProxy: true });

  // Single user: a plain per-IP limit is enough.
  // The browser tests reload every screen twice in a minute (~600 calls); production allows 1,200 per minute (a page load fires many calls).
  await app.register(rateLimit, { max: verifyIdToken === e2eVerifier ? 5_000 : 1_200, timeWindow: 60_000 });
  await app.register(helmet);
  await app.register(cors, {
    origin: (origin, cb) => cb(null, !origin || env.ALLOWED_ORIGINS.includes(origin)),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });
  app.setErrorHandler(errorHandler);

  app.get('/health', { config: { public: true } }, async () => ({ status: 'ok', apiVersion: API_VERSION }));

  await app.register(authPlugin, { verifyIdToken });
  achievementHooks(app);
  await app.register(authRoutes);
  await app.register(bodyRoutes);
  await app.register(foodRoutes);
  await app.register(logRoutes);
  await app.register(boardRoutes);
  await app.register(goalRoutes);
  await app.register(reserveRoutes);
  await app.register(accountRoutes);
  await app.register(categoryRoutes);
  await app.register(transactionRoutes);
  await app.register(cardRoutes);
  await app.register(quoteRoutes);
  await app.register(btcRoutes);
  await app.register(contributionRoutes);
  await app.register(trainingRoutes);
  await app.register(budgetRoutes);
  await app.register(recurrenceRoutes);
  await app.register(portfolioRoutes);
  await app.register(reportRoutes);
  await app.register(privacyRoutes);
  await app.register(achievementRoutes);
  return app;
}
