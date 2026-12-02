import { describe, it, expect } from 'vitest';
import { weightSummary } from './weight-goal.js';

const goal = { targetKg: 77, deadline: '2027-05-31' };

describe('weightSummary', () => {
  it('no check-ins', () => {
    const s = weightSummary({ today: '2026-12-01', goal, checkIns: [] });
    expect(s.latestKg).toBeNull();
    expect(s.monthlyPaceKg).toBeNull();
    expect(s.expected).toEqual([]);
  });

  it('pace = remaining / months left including current month', () => {
    // Dec/26 .. May/27 = 6 months; 84 - 77 = 7 kg → 1.1667 kg/month
    const s = weightSummary({ today: '2026-12-05', goal, checkIns: [{ date: '2026-12-01', weightKg: 84 }] });
    expect(s.latestKg).toBe(84);
    expect(s.remainingKg).toBe(7);
    expect(s.monthsLeft).toBe(6);
    expect(s.monthlyPaceKg).toBeCloseTo(1.1667, 3);
    expect(s.expected).toEqual([{ date: '2026-12-01', weightKg: 84 }, { date: '2027-05-31', weightKg: 77 }]);
  });

  it('uses the latest check-in by date, not by order', () => {
    const s = weightSummary({ today: '2027-01-10', goal, checkIns: [
      { date: '2027-01-05', weightKg: 82 }, { date: '2026-12-01', weightKg: 84 },
    ] });
    expect(s.latestKg).toBe(82);
    expect(s.expected[0]).toEqual({ date: '2026-12-01', weightKg: 84 });
  });

  it('goal reached → pace 0', () => {
    const s = weightSummary({ today: '2027-04-01', goal, checkIns: [{ date: '2027-04-01', weightKg: 76.5 }] });
    expect(s.remainingKg).toBe(0);
    expect(s.monthlyPaceKg).toBe(0);
  });

  it('after the deadline months left is 1 (current month)', () => {
    const s = weightSummary({ today: '2027-07-01', goal, checkIns: [{ date: '2027-06-01', weightKg: 78 }] });
    expect(s.monthsLeft).toBe(1);
    expect(s.monthlyPaceKg).toBe(1);
  });

  it('follows an edited goal', () => {
    const s = weightSummary({ today: '2026-12-05', goal: { targetKg: 75, deadline: '2027-02-28' }, checkIns: [{ date: '2026-12-01', weightKg: 84 }] });
    expect(s.remainingKg).toBe(9);
    expect(s.monthsLeft).toBe(3);
    expect(s.monthlyPaceKg).toBe(3);
    expect(s.expected.at(-1)).toEqual({ date: '2027-02-28', weightKg: 75 });
  });
});
