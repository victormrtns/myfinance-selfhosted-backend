import { describe, it, expect } from 'vitest';
import { accountBalance } from './balance.js';

describe('accountBalance', () => {
  it.each([
    ['no transactions', '100', [], '100.00'],
    ['income adds, expense subtracts', '0', [{ kind: 'INCOME', amount: '5000' }, { kind: 'EXPENSE', amount: '1200.50' }], '3799.50'],
    ['reserve deposit leaves the account', '1000', [{ kind: 'RESERVE', amount: '300', reserveKind: 'DEPOSIT' }], '700.00'],
    ['reserve withdrawal comes back', '1000', [{ kind: 'RESERVE', amount: '300', reserveKind: 'DEPOSIT' }, { kind: 'RESERVE', amount: '100', reserveKind: 'WITHDRAW' }], '800.00'],
    ['euro buy leaves in BRL (amount = brlAmount)', '10000', [{ kind: 'RESERVE', amount: '6150.75', reserveKind: 'FX_BUY' }], '3849.25'],
    ['transfer leaves the origin', '1000', [{ kind: 'TRANSFER', amount: '250.10' }], '749.90'],
    ['transfer arrives at the destination', '0', [{ kind: 'TRANSFER', amount: '250.10', incoming: true }], '250.10'],
    ['can go negative', '-50', [{ kind: 'EXPENSE', amount: '10.01' }], '-60.01'],
  ] as const)('%s', (_, initial, txs, expected) => {
    expect(accountBalance(initial, txs).toFixed(2)).toBe(expected);
  });
});
