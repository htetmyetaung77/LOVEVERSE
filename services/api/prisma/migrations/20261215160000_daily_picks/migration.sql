-- Additive only: Daily Picks (V2) + admin-tunable daily limit.
-- No existing table/column is altered destructively; old code keeps
-- working against this schema (dailyPicksLimit defaults to 5).

ALTER TABLE "beta_settings"
    ADD COLUMN "dailyPicksLimit" INTEGER NOT NULL DEFAULT 5;

CREATE TYPE "DailyPickAction" AS ENUM ('LIKE', 'SUPER_LIKE', 'PASS');

CREATE TABLE "daily_picks" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "candidateId" UUID NOT NULL,
    "dateKey" VARCHAR(10) NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "action" "DailyPickAction",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actedAt" TIMESTAMP(3),
    CONSTRAINT "daily_picks_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "daily_picks_userId_candidateId_dateKey_key"
    ON "daily_picks"("userId", "candidateId", "dateKey");
CREATE INDEX "daily_picks_userId_dateKey_idx"
    ON "daily_picks"("userId", "dateKey");
CREATE INDEX "daily_picks_candidateId_dateKey_idx"
    ON "daily_picks"("candidateId", "dateKey");
CREATE INDEX "daily_picks_dateKey_action_idx"
    ON "daily_picks"("dateKey", "action");

ALTER TABLE "daily_picks"
    ADD CONSTRAINT "daily_picks_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "daily_picks"
    ADD CONSTRAINT "daily_picks_candidateId_fkey"
    FOREIGN KEY ("candidateId") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
