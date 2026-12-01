-- Q-01 quotes cache and BTC-01 sats ledger. Strictly additive: new tables only.

-- CreateTable
CREATE TABLE "quotes" (
    "pair" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "bid" DECIMAL(18,6) NOT NULL,
    "fetched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quotes_pkey" PRIMARY KEY ("pair","date")
);

-- CreateTable
CREATE TABLE "btc_entries" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "sats" BIGINT NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "btc_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "btc_entries_user_id_date_idx" ON "btc_entries"("user_id", "date");

-- AddForeignKey
ALTER TABLE "btc_entries" ADD CONSTRAINT "btc_entries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
