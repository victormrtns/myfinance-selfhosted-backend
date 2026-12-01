-- Additive only: repeatable monthly medals, one row per earned period.
CREATE TABLE "achievement_awards" (
    "user_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "awarded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "seen_at" TIMESTAMP(3),
    CONSTRAINT "achievement_awards_pkey" PRIMARY KEY ("user_id","code","period")
);
ALTER TABLE "achievement_awards" ADD CONSTRAINT "achievement_awards_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
