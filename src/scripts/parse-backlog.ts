type Difficulty = 'FACIL' | 'MEDIO' | 'DIFICIL';
type Priority = 'BAIXA' | 'MEDIA' | 'ALTA' | 'CRITICA';
export type ParsedTask = {
  code: string; title: string; epic: string; difficulty: Difficulty; priority: Priority;
  sprintNumber: number; description: string; acceptance: { text: string; done: boolean }[];
};
export type ParsedSprint = { number: number; name: string; startDate: string; endDate: string };

const strip = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toUpperCase();
const DIFF: Record<string, Difficulty> = { FACIL: 'FACIL', MEDIO: 'MEDIO', DIFICIL: 'DIFICIL' };
const PRIO: Record<string, Priority> = { BAIXA: 'BAIXA', MEDIA: 'MEDIA', ALTA: 'ALTA', CRITICA: 'CRITICA' };

// "01–07/12" or "29/12–04/01" → ISO dates; the year rolls over when the end month < start month.
function parseRange(range: string, year: number): [string, string] {
  const [a, b] = range.split(/[–-]/).map((x) => x.trim());
  const [bd, bm] = b.split('/').map(Number);
  const [ad, am] = a.includes('/') ? a.split('/').map(Number) : [Number(a), bm];
  const endYear = bm < am ? year + 1 : year;
  const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return [iso(year, am, ad), iso(endYear, bm, bd)];
}

export function parseBacklog(md: string, year: number) {
  const sprints: ParsedSprint[] = [];
  const tasks: ParsedTask[] = [];
  let sprint = 0;
  let current: ParsedTask | null = null;

  for (const line of md.split(/\r?\n/)) {
    const single = line.match(/^## Sprint (\d+) · ([^·]+) · (.+)$/);
    if (single) {
      sprint = Number(single[1]);
      const [startDate, endDate] = parseRange(single[2], year);
      sprints.push({ number: sprint, name: single[3].trim(), startDate, endDate });
      current = null;
      continue;
    }
    if (/^## /.test(line)) { current = null; continue; }

    const head = line.match(/^\*\*([A-Z]+-\d+) · (.+?)\*\* \| ([^|]+) \| ([^|]+) \| ([^(]+?)\s*(?:\((.*)\))?\s*$/);
    if (head && sprint) {
      current = {
        code: head[1], title: head[2].trim(), epic: head[3].trim(),
        difficulty: DIFF[strip(head[4])], priority: PRIO[strip(head[5])],
        sprintNumber: sprint, description: head[6]?.trim() ?? '', acceptance: [],
      };
      tasks.push(current);
      continue;
    }

    const crit = line.match(/^- \[( |x)\] (.+)$/);
    if (crit && current) { current.acceptance.push({ text: crit[2].trim(), done: crit[1] === 'x' }); continue; }

    const row = line.match(/^\|\s*([A-Z]+-\d+)\s*\|(.+)\|\s*$/);
    if (row) {
      const [title, epic, dif, prio, num] = row[2].split('|').map((c) => c.trim());
      tasks.push({
        code: row[1], title: title.replace(/\*\*/g, '').trim(), epic,
        difficulty: DIFF[strip(dif)], priority: PRIO[strip(prio)],
        sprintNumber: Number(num), description: '', acceptance: [],
      });
      current = null;
    }
  }
  return { sprints, tasks };
}
