-- Additive only: voice intros (one per user, Postgres BYTEA like
-- profile_photos), an optional voice-intro link + key snapshot on
-- reports, and the admin-tunable upload size cap on beta_settings.
-- No existing table/column is altered destructively; old code keeps
-- working against this schema.

CREATE TABLE "voice_intros" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "storageKey" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "durationSec" DOUBLE PRECISION NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "voice_intros_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "reports" ADD COLUMN "voiceIntroId" UUID;
ALTER TABLE "reports" ADD COLUMN "voiceIntroKey" TEXT;
ALTER TABLE "beta_settings" ADD COLUMN "voiceIntroMaxBytes" INTEGER NOT NULL DEFAULT 2097152;

CREATE UNIQUE INDEX "voice_intros_userId_key" ON "voice_intros"("userId");
CREATE UNIQUE INDEX "voice_intros_storageKey_key" ON "voice_intros"("storageKey");
CREATE INDEX "voice_intros_createdAt_idx" ON "voice_intros"("createdAt");
CREATE INDEX "reports_voiceIntroId_idx" ON "reports"("voiceIntroId");
CREATE INDEX "reports_voiceIntroKey_idx" ON "reports"("voiceIntroKey");

ALTER TABLE "voice_intros"
    ADD CONSTRAINT "voice_intros_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "reports"
    ADD CONSTRAINT "reports_voiceIntroId_fkey"
    FOREIGN KEY ("voiceIntroId") REFERENCES "voice_intros"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
