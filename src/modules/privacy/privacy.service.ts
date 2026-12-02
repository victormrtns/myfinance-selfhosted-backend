import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransport, type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { prisma } from '../../shared/db/prisma.js';
import { env } from '../../shared/config/env.js';
import { AppError, NotFoundError } from '../../shared/errors/index.js';
import { toDbDate } from '../../shared/dates.js';
import { DEFAULT_SPAIN_DATE } from '../goals/goals.service.js';

// Privacy mode hides values on screen; it is not encryption. The logged-in session still reads every value,
// so these routes only decide whether the app may show them again.

export const CHALLENGE_TTL_MS = 2 * 60_000;
export const PIN_MAX_TRIES = 5;
export const PIN_LOCK_MS = 15 * 60_000;

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${(await scryptAsync(pin, salt, 32)).toString('hex')}`;
}
async function pinMatches(pin: string, stored: string): Promise<boolean> {
  const [, salt, hash] = stored.split('$');
  const want = Buffer.from(hash ?? '', 'hex');
  const got = await scryptAsync(pin, Buffer.from(salt ?? '', 'hex'), 32);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** The settings row is normally created by the goals seed; privacy may be touched first. */
const saveSettings = (userId: string, data: { pinHash?: string | null; pinFailedCount?: number; pinLockedUntil?: Date | null; hideOnOpen?: boolean; autoHideMinutes?: number }) =>
  prisma.userSettings.upsert({ where: { userId }, update: data, create: { userId, spainDate: toDbDate(DEFAULT_SPAIN_DATE), ...data } });

export async function getPrivacy(userId: string) {
  const [s, credentials] = await Promise.all([
    prisma.userSettings.findUnique({ where: { userId } }),
    prisma.webauthnCredential.findMany({ where: { userId }, orderBy: { createdAt: 'asc' }, select: { id: true, deviceName: true, createdAt: true, lastUsedAt: true } }),
  ]);
  return {
    hideOnOpen: s?.hideOnOpen ?? true,
    autoHideMinutes: s?.autoHideMinutes ?? 5,
    hasPin: !!s?.pinHash,
    pinLockedUntil: s?.pinLockedUntil && s.pinLockedUntil > new Date() ? s.pinLockedUntil : null,
    credentials,
  };
}

export async function updatePrivacy(userId: string, data: { hideOnOpen?: boolean; autoHideMinutes?: number }) {
  await saveSettings(userId, data);
  return getPrivacy(userId);
}

/** Sets, changes or (null) removes the PIN. A new PIN starts with a clean count. */
export async function setPin(userId: string, pin: string | null) {
  await saveSettings(userId, { pinHash: pin === null ? null : await hashPin(pin), pinFailedCount: 0, pinLockedUntil: null });
  return getPrivacy(userId);
}

const locked = (until: Date | null) => {
  const min = until ? Math.max(1, Math.ceil((until.getTime() - Date.now()) / 60_000)) : PIN_LOCK_MS / 60_000;
  return new AppError(`PIN bloqueado por muitas tentativas. Tente de novo em ${min} min.`, 429, 'PIN_LOCKED');
};

export async function verifyPin(userId: string, pin: string): Promise<void> {
  const now = new Date();
  await prisma.userSettings.updateMany({ where: { userId, pinLockedUntil: { lte: now } }, data: { pinLockedUntil: null, pinFailedCount: 0 } });
  // The try is counted before the PIN is checked, in one UPDATE: parallel guesses cannot share more than PIN_MAX_TRIES.
  const { count } = await prisma.userSettings.updateMany({
    where: { userId, pinHash: { not: null }, pinLockedUntil: null, pinFailedCount: { lt: PIN_MAX_TRIES } },
    data: { pinFailedCount: { increment: 1 } },
  });
  const s = await prisma.userSettings.findUnique({ where: { userId } });
  if (!s?.pinHash) throw new AppError('Nenhum PIN cadastrado', 409, 'PIN_NOT_SET');
  if (!count) throw locked(s.pinLockedUntil);
  if (await pinMatches(pin, s.pinHash)) {
    await prisma.userSettings.update({ where: { userId }, data: { pinFailedCount: 0 } });
    return;
  }
  const left = PIN_MAX_TRIES - s.pinFailedCount;
  if (left > 0) throw new AppError(`PIN incorreto. ${left === 1 ? 'Resta 1 tentativa' : `Restam ${left} tentativas`}.`, 403, 'PIN_INVALID');
  const until = new Date(now.getTime() + PIN_LOCK_MS);
  await prisma.userSettings.update({ where: { userId }, data: { pinLockedUntil: until } });
  throw locked(until);
}

// ── WebAuthn ────────────────────────────────────────────────────────────────

type Kind = 'registration' | 'authentication';

async function storeChallenge(userId: string, kind: Kind, challenge: string) {
  await prisma.webauthnChallenge.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  await prisma.webauthnChallenge.create({ data: { userId, kind, challenge, expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS) } });
}

/**
 * Single use: the challenge the client signed is deleted as it is claimed, before any verification,
 * so a replay, a parallel verify or a retry after a failed check all find nothing.
 */
async function claimChallenge(userId: string, kind: Kind, clientDataJSON: string): Promise<string> {
  let challenge: unknown;
  try {
    challenge = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8')).challenge;
  } catch { /* falls through to the refusal below */ }
  const { count } = typeof challenge === 'string'
    ? await prisma.webauthnChallenge.deleteMany({ where: { userId, kind, challenge, expiresAt: { gt: new Date() } } })
    : { count: 0 };
  if (!count) throw new AppError('Desafio expirado ou já usado. Tente de novo.', 400, 'WEBAUTHN_CHALLENGE');
  return challenge as string;
}

const failed = () => new AppError('Não foi possível validar a biometria deste aparelho', 400, 'WEBAUTHN_FAILED');
const transportsOf = (t: string[]) => t as AuthenticatorTransport[];

export async function registrationOptions(userId: string) {
  const [user, creds] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId } }),
    prisma.webauthnCredential.findMany({ where: { userId } }),
  ]);
  const options = await generateRegistrationOptions({
    rpName: 'MaiLaife',
    rpID: env.WEBAUTHN_RP_ID,
    userName: user.email,
    userID: new TextEncoder().encode(userId),
    attestationType: 'none',
    excludeCredentials: creds.map((c) => ({ id: c.credentialId, transports: transportsOf(c.transports) })),
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
  });
  await storeChallenge(userId, 'registration', options.challenge);
  return options;
}

export async function verifyRegistration(userId: string, response: RegistrationResponseJSON, deviceName: string) {
  const expectedChallenge = await claimChallenge(userId, 'registration', response.response.clientDataJSON);
  const result = await verifyRegistrationResponse({
    response, expectedChallenge, expectedOrigin: env.WEBAUTHN_ORIGINS, expectedRPID: env.WEBAUTHN_RP_ID, requireUserVerification: true,
  }).catch(() => null);
  if (!result?.verified) throw failed();
  const { credential } = result.registrationInfo;
  await prisma.webauthnCredential.create({
    data: { userId, credentialId: credential.id, publicKey: Buffer.from(credential.publicKey), counter: credential.counter, transports: response.response.transports ?? [], deviceName },
  });
  return getPrivacy(userId);
}

export async function removeCredential(userId: string, id: string) {
  const { count } = await prisma.webauthnCredential.deleteMany({ where: { id, userId } });
  if (!count) throw new NotFoundError('Credential');
  return getPrivacy(userId);
}

export async function authenticationOptions(userId: string) {
  const creds = await prisma.webauthnCredential.findMany({ where: { userId } });
  if (!creds.length) throw new AppError('Nenhum aparelho cadastrado', 409, 'WEBAUTHN_NO_CREDENTIAL');
  const options = await generateAuthenticationOptions({
    rpID: env.WEBAUTHN_RP_ID,
    allowCredentials: creds.map((c) => ({ id: c.credentialId, transports: transportsOf(c.transports) })),
    userVerification: 'required',
  });
  await storeChallenge(userId, 'authentication', options.challenge);
  return options;
}

export async function verifyAuthentication(userId: string, response: AuthenticationResponseJSON): Promise<void> {
  const expectedChallenge = await claimChallenge(userId, 'authentication', response.response.clientDataJSON);
  const cred = await prisma.webauthnCredential.findFirst({ where: { userId, credentialId: response.id } });
  if (!cred) throw failed();
  // Also refuses a signature counter that did not move forward (a cloned authenticator).
  const result = await verifyAuthenticationResponse({
    response, expectedChallenge, expectedOrigin: env.WEBAUTHN_ORIGINS, expectedRPID: env.WEBAUTHN_RP_ID, requireUserVerification: true,
    credential: { id: cred.credentialId, publicKey: new Uint8Array(cred.publicKey), counter: Number(cred.counter), transports: transportsOf(cred.transports) },
  }).catch(() => null);
  if (!result?.verified) throw failed();
  await prisma.webauthnCredential.update({ where: { id: cred.id }, data: { counter: result.authenticationInfo.newCounter, lastUsedAt: new Date() } });
}
