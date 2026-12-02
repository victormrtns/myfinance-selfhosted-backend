-- Sprint 4: credit cards (FIN-04) and debts (FIN-10). Strictly additive: nothing is dropped, renamed or rewritten.
-- A card is an account of type CREDIT_CARD; existing rows keep NULL in every new column.

-- AlterEnum
ALTER TYPE "AccountType" ADD VALUE 'CREDIT_CARD';

-- AlterEnum
ALTER TYPE "TxKind" ADD VALUE 'CARD_PAYMENT';

-- AlterTable
ALTER TABLE "accounts"
  ADD COLUMN "closing_day" INTEGER,
  ADD COLUMN "due_day" INTEGER,
  ADD COLUMN "credit_limit" DECIMAL(14,2);

-- AlterTable: an invoice payment is one row (account_id = paying account, card_id = card, invoice_month = 'YYYY-MM')
ALTER TABLE "transactions"
  ADD COLUMN "card_id" UUID,
  ADD COLUMN "invoice_month" TEXT;

-- CreateIndex
CREATE INDEX "transactions_card_id_idx" ON "transactions"("card_id");

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_card_id_fkey" FOREIGN KEY ("card_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
