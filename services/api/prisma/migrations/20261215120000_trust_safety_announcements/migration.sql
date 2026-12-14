-- Additive only: registration kill-switch, admin audit trail,
-- bilingual announcements. No existing table/column is altered
-- destructively; old code keeps working against this schema
-- (registrationOpen defaults to true).

ALTER TABLE "beta_settings"
    ADD COLUMN "registrationOpen" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "admin_audit_logs" (
    "id" UUID NOT NULL,
    "adminId" UUID NOT NULL,
    "action" VARCHAR(100) NOT NULL,
    "targetType" VARCHAR(50),
    "targetId" VARCHAR(100),
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "admin_audit_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "admin_audit_logs_createdAt_idx" ON "admin_audit_logs"("createdAt");
CREATE INDEX "admin_audit_logs_adminId_createdAt_idx" ON "admin_audit_logs"("adminId", "createdAt");
CREATE INDEX "admin_audit_logs_action_createdAt_idx" ON "admin_audit_logs"("action", "createdAt");

CREATE TABLE "announcements" (
    "id" UUID NOT NULL,
    "titleMy" VARCHAR(200) NOT NULL,
    "bodyMy" VARCHAR(2000) NOT NULL,
    "titleEn" VARCHAR(200) NOT NULL,
    "bodyEn" VARCHAR(2000) NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "announcements_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "announcements_published_updatedAt_idx" ON "announcements"("published", "updatedAt");
