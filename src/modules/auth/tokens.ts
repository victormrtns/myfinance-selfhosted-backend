import { createHash, randomBytes } from 'node:crypto';

export const BOT_PREFIX = 'recta_bot_';
export const generateToken = (): string => BOT_PREFIX + randomBytes(32).toString('base64url');
export const hashToken = (raw: string): string => createHash('sha256').update(raw).digest('hex');
