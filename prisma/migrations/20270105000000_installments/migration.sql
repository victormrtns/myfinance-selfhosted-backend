-- Card purchase in installments: one EXPENSE row per installment sharing installment_group_id.
-- invoice_month (already used by CARD_PAYMENT) holds each installment's invoice. Additive only.
ALTER TABLE "transactions" ADD COLUMN "installment_group_id" UUID,
ADD COLUMN "installment_number" INTEGER,
ADD COLUMN "installment_count" INTEGER;

CREATE INDEX "transactions_installment_group_id_idx" ON "transactions"("installment_group_id");
