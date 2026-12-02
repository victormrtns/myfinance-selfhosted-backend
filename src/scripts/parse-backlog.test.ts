import { describe, it, expect } from 'vitest';
import { parseBacklog } from './parse-backlog.js';

const md = `
## Sprint 1 · 01–07/12 · App no ar com Dieta e Corpo

**Objetivo:** registrar comida.

**F-02 · Login com lista de e-mails permitidos** | Fundação | Médio | Crítica (nada muito dificil)



- [ ] Só e-mail e senha
- [x] "Esqueci minha senha"

**D-02 · Alimentos personalizados** | Dieta | Fácil | Alta
- [ ] Criar e editar

---

## Sprints 6–9 · janeiro · Finanças completas

| ID     | Task                       | Épico    | Dif.    | Prior.  | Sprint |
| ------ | -------------------------- | -------- | ------- | ------- | ------ |
| FIN-03 | **Orçamento gamificado**   | Finanças | Difícil | Crítica | 6      |
`;

describe('parseBacklog', () => {
  it('parses sprints, tasks, notes and acceptance criteria', () => {
    const r = parseBacklog(md, 2026);
    expect(r.sprints).toEqual([{ number: 1, name: 'App no ar com Dieta e Corpo', startDate: '2026-12-01', endDate: '2026-12-07' }]);
    expect(r.tasks[0]).toEqual({
      code: 'F-02', title: 'Login com lista de e-mails permitidos', epic: 'Fundação', difficulty: 'MEDIO', priority: 'CRITICA',
      sprintNumber: 1, description: 'nada muito dificil',
      acceptance: [{ text: 'Só e-mail e senha', done: false }, { text: '"Esqueci minha senha"', done: true }],
    });
    expect(r.tasks[1]).toMatchObject({ code: 'D-02', difficulty: 'FACIL', priority: 'ALTA', acceptance: [{ text: 'Criar e editar', done: false }] });
  });

  it('parses table rows of later sprints', () => {
    const fin = parseBacklog(md, 2026).tasks.find((t) => t.code === 'FIN-03');
    expect(fin).toMatchObject({ title: 'Orçamento gamificado', epic: 'Finanças', difficulty: 'DIFICIL', priority: 'CRITICA', sprintNumber: 6, acceptance: [] });
  });
});
