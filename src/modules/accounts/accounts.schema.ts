import { z } from 'zod';

export const signedMoney = z.string().regex(/^-?\d{1,12}(\.\d{1,2})?$/, 'Use 1234.56');
export const accountType = z.enum(['CHECKING', 'SAVINGS', 'CASH', 'INVESTMENT', 'OTHER']);
export const createAccountSchema = z.object({
  name: z.string().trim().min(1).max(60),
  type: accountType.default('CHECKING'),
  initialBalance: signedMoney.default('0'),
});
export const updateAccountSchema = z.object({
  name: z.string().trim().min(1).max(60),
  type: accountType,
  initialBalance: signedMoney,
  archived: z.boolean(),
}).partial();
