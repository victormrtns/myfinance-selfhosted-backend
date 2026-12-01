-- FIN-03 budget: per month an overall cap (budget_months) and per expense category limits (budget_lines).
-- Additive only: two new tables.
CREATE TABLE "budget_months" (
    "user_id" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "limit" DECIMAL(14,2),

    CONSTRAINT "budget_months_pkey" PRIMARY KEY ("user_id","month")
);

CREATE TABLE "budget_lines" (
    "user_id" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "category_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "budget_lines_pkey" PRIMARY KEY ("user_id","month","category_id")
);

ALTER TABLE "budget_months" ADD CONSTRAINT "budget_months_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "budget_lines" ADD CONSTRAINT "budget_lines_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "budget_lines" ADD CONSTRAINT "budget_lines_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;
