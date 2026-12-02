-- Transfer between accounts: one transaction row, kind TRANSFER, account_id = origin, to_account_id = destination.
-- Additive only: a new enum value, a nullable column, an index and a FK.
ALTER TYPE "TxKind" ADD VALUE 'TRANSFER';

ALTER TABLE "transactions" ADD COLUMN "to_account_id" UUID;

CREATE INDEX "transactions_to_account_id_idx" ON "transactions"("to_account_id");

ALTER TABLE "transactions" ADD CONSTRAINT "transactions_to_account_id_fkey" FOREIGN KEY ("to_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
