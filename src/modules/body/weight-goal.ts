export type WeightGoal = { targetKg: number; deadline: string };

const monthIndex = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;

export function weightSummary(input: { today: string; goal: WeightGoal; checkIns: { date: string; weightKg: number }[] }) {
  const { goal } = input;
  const sorted = [...input.checkIns].sort((a, b) => a.date.localeCompare(b.date));
  const first = sorted[0];
  const latest = sorted[sorted.length - 1];
  const monthsLeft = Math.max(1, monthIndex(goal.deadline) - monthIndex(input.today) + 1);
  if (!latest) {
    return { latestKg: null, remainingKg: null, monthsLeft, monthlyPaceKg: null, expected: [] as { date: string; weightKg: number }[] };
  }
  const remainingKg = Math.max(0, Math.round((latest.weightKg - goal.targetKg) * 100) / 100);
  return {
    latestKg: latest.weightKg,
    remainingKg,
    monthsLeft,
    monthlyPaceKg: remainingKg / monthsLeft,
    expected: [
      { date: first.date, weightKg: first.weightKg },
      { date: goal.deadline, weightKg: goal.targetKg },
    ],
  };
}
