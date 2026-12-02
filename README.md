# MaiLaife API

API do **MaiLaife**, app pessoal (um usuário) de metas de 2027: reserva para a Espanha em reais e euros, bitcoin, finanças, treinos, dieta e corpo, com medalhas.

Produção: https://mailaife-api.vercel.app · Frontend: [myfinance-selfhosted-frontend](https://github.com/victormrtns/myfinance-selfhosted-frontend)

## Stack

- Node 20+, TypeScript, **Fastify 4**, **Zod**
- **Prisma 7** (cliente gerado em `src/generated/prisma`, adapter `pg`) sobre **PostgreSQL**
- Autenticação: Firebase ID token (login Google), restrita a uma lista de e-mails
- Testes: **Vitest** com `app.inject`, contra um Postgres real
- Hospedagem: Vercel (função em `api/index.js`, região `gru1`) + Neon (Postgres)

## Módulos (`src/modules`)

| Área | Módulos |
|---|---|
| Metas e painel | `goals`, `achievements` (89 medalhas), `reports` (mês, metas, finanças) |
| Reserva e investimentos | `reserves` (BRL e EUR, câmbio), `contributions` (aporte mínimo), `btc`, `portfolio`, `quotes` |
| Finanças | `accounts`, `transactions` (transferências), `cards` (fatura, parcelas), `budget`, `categories`, `recurrences` |
| Saúde | `training` (+ progresso), `diet` (+ histórico), `body` |
| Outros | `auth`, `privacy` (WebAuthn/PIN para revelar valores), `board` (sprints e tasks) |

## Como rodar

```bash
npm install
cp .env.example .env          # preencha as variáveis abaixo
npx prisma migrate deploy
npm run dev                   # http://localhost:3000, GET /health
```

Variáveis (nomes; nunca commite valores):

| Variável | Uso |
|---|---|
| `DATABASE_URL` | Postgres |
| `AUTH_ALLOWED_EMAILS` | e-mails que podem entrar |
| `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` | validar o token do Firebase |
| `ALLOWED_ORIGINS` | CORS (origem do frontend) |
| `CRON_SECRET` | protege `/cron/recurrences` |
| `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGINS` | modo privacidade (rpId = domínio do frontend) |
| `E2E_FAKE_AUTH` | só local, para os testes de navegador; o app recusa subir com ela em produção |

## Scripts

| Comando | O que faz |
|---|---|
| `npm run dev` | servidor com reload |
| `npm test` | suíte completa (usa `TEST_DATABASE_URL` se definida) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run build` / `npm start` | build e execução |
| `npm run e2e:server` | API local em modo de teste para o Playwright do frontend |

## Regras de produção

O app está em uso real desde 01/12/2026. A cada deploy:

1. Migrations só aditivas (tabela nova, coluna nullable ou com default, valor novo de enum).
2. Branch de backup no Neon e ensaio da migration numa branch descartável.
3. Suíte completa verde e `npm run e2e` no frontend.
4. `npx prisma migrate deploy` no banco de produção, `npx vercel deploy --prod`.
5. Smoke test (`/health`, rotas novas respondem 401 sem login) e conferência das contagens.

## Job diário

`vercel.json` agenda `GET /cron/recurrences` todo dia às 9h (`Authorization: Bearer $CRON_SECRET`). É idempotente: lança as recorrências do dia sem duplicar.

## Documentação

- `docs/backlog/` — backlog e replanejamentos
- `docs/superpowers/plans/` e `specs/` — planos e decisões de cada sprint
- Design: `docs/design-system/` no repositório do frontend
