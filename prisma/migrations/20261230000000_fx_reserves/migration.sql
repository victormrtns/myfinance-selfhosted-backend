-- R-02 euro reserves and FX buys. Strictly additive: new enum value and nullable columns.

-- AlterEnum
ALTER TYPE "ReserveMoveKind" ADD VALUE 'FX_BUY';

-- AlterTable
ALTER TABLE "reserve_moves" ADD COLUMN "brl_amount" DECIMAL(14,2),
ADD COLUMN "paired_move_id" UUID,
ADD COLUMN "rate" DECIMAL(14,6);

-- CreateIndex
CREATE UNIQUE INDEX "reserve_moves_paired_move_id_key" ON "reserve_moves"("paired_move_id");

-- AddForeignKey
ALTER TABLE "reserve_moves" ADD CONSTRAINT "reserve_moves_paired_move_id_fkey" FOREIGN KEY ("paired_move_id") REFERENCES "reserve_moves"("id") ON DELETE CASCADE ON UPDATE CASCADE;
