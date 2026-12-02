-- Additive only: BTC buys may record the BRL paid (null = valued at the current quote, neutral);
-- the user's minimum monthly contribution (null = suggest from the Spain goal pace).
ALTER TABLE "btc_entries" ADD COLUMN "brl_paid" DECIMAL(14,2);
ALTER TABLE "user_settings" ADD COLUMN "min_monthly_contribution" DECIMAL(14,2);
