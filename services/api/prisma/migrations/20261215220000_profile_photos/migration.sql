-- Additive only: user-uploaded profile photos stored in Postgres.
-- Served auth-only at GET /profile/photos/:storageKey; existing
-- photoUrl/photos entries (https URLs, tg:<file_id>) are untouched
-- and old code keeps working against this schema.

-- CreateTable
CREATE TABLE "profile_photos" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "storageKey" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "profile_photos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "profile_photos_storageKey_key" ON "profile_photos"("storageKey");

-- CreateIndex
CREATE INDEX "profile_photos_userId_idx" ON "profile_photos"("userId");

-- AddForeignKey
ALTER TABLE "profile_photos" ADD CONSTRAINT "profile_photos_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
