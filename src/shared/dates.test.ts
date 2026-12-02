import { describe, it, expect } from 'vitest';
import { todayLocal, addDays, toDbDate, fromDbDate, monthKey, daysInRange } from './dates.js';
import { normalizeSearch } from './text.js';

describe('dates', () => {
  it('todayLocal uses America/Sao_Paulo', () => {
    // 2026-12-02 02:30 UTC is still 2026-12-01 in São Paulo (UTC-3)
    expect(todayLocal(new Date('2026-12-02T02:30:00Z'))).toBe('2026-12-01');
    expect(todayLocal(new Date('2026-12-02T03:30:00Z'))).toBe('2026-12-02');
  });
  it('addDays crosses months and years', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
  });
  it('round-trips DB dates without timezone drift', () => {
    expect(fromDbDate(toDbDate('2027-05-31'))).toBe('2027-05-31');
  });
  it('monthKey and daysInRange', () => {
    expect(monthKey('2026-12-07')).toBe('2026-12');
    expect(daysInRange('2026-11-29', '2026-12-01')).toEqual(['2026-11-29', '2026-11-30', '2026-12-01']);
  });
});

describe('normalizeSearch', () => {
  it('strips accents and lowercases', () => {
    expect(normalizeSearch('Pão, trigo, FRANCÊS')).toBe('pao, trigo, frances');
  });
});
