-- CreateEnum
CREATE TYPE "GoalKind" AS ENUM ('SPAIN_RESERVE', 'BTC_SATS', 'TRAINING_JIU', 'TRAINING_GYM', 'WEIGHT', 'CUSTOM');

-- CreateEnum
CREATE TYPE "GoalAggregation" AS ENUM ('SUM', 'LAST');

-- CreateEnum
CREATE TYPE "Currency" AS ENUM ('BRL', 'EUR');

-- CreateEnum
CREATE TYPE "ReserveMoveKind" AS ENUM ('DEPOSIT', 'WITHDRAW');

-- CreateTable
CREATE TABLE "goals" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" "GoalKind" NOT NULL,
    "title" TEXT NOT NULL,
    "target" DECIMAL(16,2) NOT NULL,
    "unit" TEXT NOT NULL,
    "start_date" DATE NOT NULL,
    "deadline" DATE NOT NULL,
    "deadline_max" DATE,
    "start_value" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "aggregation" "GoalAggregation" NOT NULL DEFAULT 'SUM',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "goals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goal_entries" (
    "id" UUID NOT NULL,
    "goal_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "value" DECIMAL(16,2) NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "goal_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reserves" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "currency" "Currency" NOT NULL DEFAULT 'BRL',
    "counts_toward_goal_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reserves_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reserve_moves" (
    "id" UUID NOT NULL,
    "reserve_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "kind" "ReserveMoveKind" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reserve_moves_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_settings" (
    "user_id" UUID NOT NULL,
    "spain_date" DATE NOT NULL,
    "goals_seeded" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "user_settings_pkey" PRIMARY KEY ("user_id")
);

-- CreateIndex
CREATE INDEX "goals_user_id_idx" ON "goals"("user_id");

-- CreateIndex
CREATE INDEX "goal_entries_goal_id_date_idx" ON "goal_entries"("goal_id", "date");

-- CreateIndex
CREATE INDEX "reserve_moves_reserve_id_date_idx" ON "reserve_moves"("reserve_id", "date");

-- AddForeignKey
ALTER TABLE "goals" ADD CONSTRAINT "goals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goal_entries" ADD CONSTRAINT "goal_entries_goal_id_fkey" FOREIGN KEY ("goal_id") REFERENCES "goals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reserves" ADD CONSTRAINT "reserves_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reserves" ADD CONSTRAINT "reserves_counts_toward_goal_id_fkey" FOREIGN KEY ("counts_toward_goal_id") REFERENCES "goals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reserve_moves" ADD CONSTRAINT "reserve_moves_reserve_id_fkey" FOREIGN KEY ("reserve_id") REFERENCES "reserves"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
