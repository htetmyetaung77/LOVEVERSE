-- Additive only: conversational bot flow state.
CREATE TABLE "bot_sessions" (
    "id" UUID NOT NULL,
    "telegramId" BIGINT NOT NULL,
    "userId" UUID,
    "step" TEXT NOT NULL DEFAULT 'language',
    "locale" TEXT NOT NULL DEFAULT 'my',
    "data" JSONB NOT NULL DEFAULT '{}',
    "referralCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "bot_sessions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "bot_sessions_telegramId_key" ON "bot_sessions"("telegramId");
CREATE INDEX "bot_sessions_step_idx" ON "bot_sessions"("step");
