-- Additive only: Stories (24h PHOTO/TEXT), views, heart reactions,
-- and an optional story link on reports. No existing table/column is
-- altered destructively; old code keeps working against this schema.

CREATE TYPE "StoryType" AS ENUM ('PHOTO', 'TEXT');
CREATE TYPE "StoryReactionType" AS ENUM ('HEART');

CREATE TABLE "stories" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "type" "StoryType" NOT NULL,
    "text" VARCHAR(280),
    "bgColor" VARCHAR(32),
    "photoKey" TEXT,
    "contentType" TEXT,
    "sizeBytes" INTEGER,
    "data" BYTEA,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "stories_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "story_views" (
    "id" UUID NOT NULL,
    "storyId" UUID NOT NULL,
    "viewerId" UUID NOT NULL,
    "viewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "story_views_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "story_reactions" (
    "id" UUID NOT NULL,
    "storyId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "type" "StoryReactionType" NOT NULL DEFAULT 'HEART',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "story_reactions_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "reports" ADD COLUMN "storyId" UUID;

CREATE UNIQUE INDEX "stories_photoKey_key" ON "stories"("photoKey");
CREATE INDEX "stories_userId_createdAt_idx" ON "stories"("userId", "createdAt");
CREATE INDEX "stories_expiresAt_idx" ON "stories"("expiresAt");
CREATE INDEX "stories_deletedAt_expiresAt_idx" ON "stories"("deletedAt", "expiresAt");
CREATE UNIQUE INDEX "story_views_storyId_viewerId_key" ON "story_views"("storyId", "viewerId");
CREATE INDEX "story_views_storyId_viewedAt_idx" ON "story_views"("storyId", "viewedAt");
CREATE INDEX "story_views_viewerId_idx" ON "story_views"("viewerId");
CREATE UNIQUE INDEX "story_reactions_storyId_userId_key" ON "story_reactions"("storyId", "userId");
CREATE INDEX "story_reactions_storyId_createdAt_idx" ON "story_reactions"("storyId", "createdAt");
CREATE INDEX "story_reactions_userId_idx" ON "story_reactions"("userId");
CREATE INDEX "reports_storyId_idx" ON "reports"("storyId");

ALTER TABLE "stories"
    ADD CONSTRAINT "stories_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "story_views"
    ADD CONSTRAINT "story_views_storyId_fkey"
    FOREIGN KEY ("storyId") REFERENCES "stories"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "story_views"
    ADD CONSTRAINT "story_views_viewerId_fkey"
    FOREIGN KEY ("viewerId") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "story_reactions"
    ADD CONSTRAINT "story_reactions_storyId_fkey"
    FOREIGN KEY ("storyId") REFERENCES "stories"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "story_reactions"
    ADD CONSTRAINT "story_reactions_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "reports"
    ADD CONSTRAINT "reports_storyId_fkey"
    FOREIGN KEY ("storyId") REFERENCES "stories"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
