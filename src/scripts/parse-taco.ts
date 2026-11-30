export type TacoRow = {
  tacoId: number; name: string; category: string;
  kcal100g: number; protein100g: number; carbs100g: number; fat100g: number;
};

const splitCsvLine = (line: string): string[] => {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
};

const num = (v: string | undefined): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
};

export function parseTacoCsv(csv: string): TacoRow[] {
  const [head, ...lines] = csv.trim().split(/\r?\n/);
  const cols = splitCsvLine(head);
  const at = (row: string[], name: string) => row[cols.indexOf(name)];
  return lines.filter(Boolean).map((line) => {
    const r = splitCsvLine(line);
    return {
      tacoId: Number(at(r, 'id')),
      name: at(r, 'description'),
      category: at(r, 'category'),
      kcal100g: num(at(r, 'energy_kcal')),
      protein100g: num(at(r, 'protein_g')),
      fat100g: num(at(r, 'lipid_g')),
      carbs100g: num(at(r, 'carbohydrate_g')),
    };
  });
}
