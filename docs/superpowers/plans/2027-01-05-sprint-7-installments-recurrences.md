# Sprint 7 — Parcelamento no cartão e Recorrências (decisões)

## Parcelamento
- **Modelo:** uma `Transaction` EXPENSE por parcela, todas no cartão (`account_id` = cartão), ligadas por `installment_group_id`, com `installment_number`/`installment_count` ("3/10").
- **Fatura:** cada parcela grava `invoice_month` = fatura da compra (`cycleOf`) + (k−1). `buildInvoices` usa `invoiceMonth ?? cycleOf(date)` para compras, então fatura, FIN-10 e limite saem da mesma soma de linhas.
- **Data da linha:** parcela k é datada k−1 meses após a compra (mesmo dia, limitado ao fim do mês). Extrato e resumo mensais (por data) mostram uma parcela por mês.
- **Limite/dívida:** todas as parcelas existem desde a compra → o limite usado conta o total.
- **Orçamento:** parcela conta no mês da sua fatura (`invoiceMonth`); compra à vista segue pela data da compra.
- **Centavos:** sobra da divisão vai na 1ª parcela (1000/3 = 333,34 + 333,33 + 333,33).
- **Excluir:** apaga as parcelas com `invoice_month` ≥ fatura aberta hoje; as de faturas fechadas ficam (409 se só restam essas). Editar parcela muda só valor, descrição, categoria e nota.

## Recorrências
- **Modelo:** `recurrences` (conta ou cartão, INCOME/EXPENSE, MONTHLY/WEEKLY, início, fim opcional, `next_date`, `paused`). Mensal repete no dia do início (31 → último dia do mês).
- **Job:** `runDue` lança de `next_date` até hoje e avança `next_date` (null = passou do fim). Lock `FOR UPDATE` na regra + único `(recurrence_id, recurrence_date)` → idempotente. Lançamento apagado à mão não volta.
- **Gatilhos:** Vercel Cron diário `GET /cron/recurrences` (`Authorization: Bearer $CRON_SECRET`; 503 sem secret) e `GET /transactions` / `/transactions/summary` (o cron pode atrasar).
- Lançamento gerado é uma transação comum (editável sem mudar a regra). Retomar uma regra pausada não lança o que venceu durante a pausa. Excluir a regra mantém os lançamentos.
- **Deploy:** definir `CRON_SECRET` nas envs do projeto `recta-api` na Vercel.
