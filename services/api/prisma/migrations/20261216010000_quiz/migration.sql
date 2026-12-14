-- Additive only: Compatibility Quiz questions + one submission per
-- user. No existing table/column is altered destructively; old code
-- keeps working against this schema. The 18 bilingual seed questions
-- are inserted by QuizService on startup when quiz_questions is
-- empty (so later admin edits persist and are never overwritten).

CREATE TYPE "QuizCategory" AS ENUM (
    'PERSONALITY',
    'INTERESTS',
    'LIFESTYLE',
    'COMMUNICATION',
    'RELATIONSHIP_GOALS',
    'VALUES'
);
CREATE TYPE "QuizQuestionType" AS ENUM ('SINGLE', 'MULTI');

CREATE TABLE "quiz_questions" (
    "id" UUID NOT NULL,
    "category" "QuizCategory" NOT NULL,
    "textMy" VARCHAR(500) NOT NULL,
    "textEn" VARCHAR(500) NOT NULL,
    "type" "QuizQuestionType" NOT NULL DEFAULT 'SINGLE',
    "options" JSONB NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "quiz_questions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "user_quiz_submissions" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "answers" JSONB NOT NULL DEFAULT '{}',
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "user_quiz_submissions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "quiz_questions_active_sortOrder_idx" ON "quiz_questions"("active", "sortOrder");
CREATE INDEX "quiz_questions_category_sortOrder_idx" ON "quiz_questions"("category", "sortOrder");
CREATE UNIQUE INDEX "user_quiz_submissions_userId_key" ON "user_quiz_submissions"("userId");
CREATE INDEX "user_quiz_submissions_completedAt_idx" ON "user_quiz_submissions"("completedAt");

ALTER TABLE "user_quiz_submissions"
    ADD CONSTRAINT "user_quiz_submissions_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
