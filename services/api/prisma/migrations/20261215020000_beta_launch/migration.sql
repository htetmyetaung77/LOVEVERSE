-- Additive only: beta access settings singleton.
CREATE TABLE "beta_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "maxUsers" INTEGER NOT NULL DEFAULT 0,
    "inviteOnly" BOOLEAN NOT NULL DEFAULT false,
    "updatedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "beta_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "beta_settings_singleton" CHECK ("id" = 1),
    CONSTRAINT "beta_settings_maxUsers_nonnegative" CHECK ("maxUsers" >= 0)
);

-- No seed row: BetaSettingsService creates the singleton lazily from
-- BETA_MAX_USERS / BETA_INVITE_ONLY env defaults on first use, after
-- which the DB row (admin-controlled) wins over env.
