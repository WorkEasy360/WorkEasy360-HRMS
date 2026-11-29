-- WorkEasy360 sign-in from the Android app (docs/workeasy360-sso.md, "The Android app").
-- Additive only: one column with a default, one new table. Nothing existing is rewritten.

-- AlterTable
ALTER TABLE "workeasy360_flows" ADD COLUMN "appChallenge" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "workeasy360_app_handoffs" (
    "id" TEXT NOT NULL,
    "appChallenge" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "next" TEXT NOT NULL DEFAULT '/dashboard',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workeasy360_app_handoffs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "workeasy360_app_handoffs_expiresAt_idx" ON "workeasy360_app_handoffs"("expiresAt");
