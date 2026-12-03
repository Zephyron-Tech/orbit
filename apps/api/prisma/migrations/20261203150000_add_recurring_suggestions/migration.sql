-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'RECURRING_DETECTED';

-- CreateEnum
CREATE TYPE "RecurringSuggestionKind" AS ENUM ('INCOME', 'EXPENSE', 'SAVINGS');

-- CreateEnum
CREATE TYPE "RecurringSuggestionStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DISMISSED');

-- CreateTable
CREATE TABLE "RecurringSuggestion" (
    "id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "kind" "RecurringSuggestionKind" NOT NULL,
    "status" "RecurringSuggestionStatus" NOT NULL DEFAULT 'PENDING',
    "accountId" TEXT NOT NULL,
    "targetAccountId" TEXT,
    "merchantKey" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "dueDay" INTEGER NOT NULL,
    "categoryId" TEXT,
    "occurrences" JSONB NOT NULL,
    "createdEntityId" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecurringSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RecurringSuggestion_fingerprint_key" ON "RecurringSuggestion"("fingerprint");

-- CreateIndex
CREATE INDEX "RecurringSuggestion_status_idx" ON "RecurringSuggestion"("status");

-- AddForeignKey
ALTER TABLE "RecurringSuggestion" ADD CONSTRAINT "RecurringSuggestion_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecurringSuggestion" ADD CONSTRAINT "RecurringSuggestion_targetAccountId_fkey" FOREIGN KEY ("targetAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable: new users get the new toggle on; existing users are backfilled so the strict preference parse keeps working.
ALTER TABLE "User" ALTER COLUMN "notificationPreferences" SET DEFAULT '{"insuranceRenewal":true,"portfolioDigest":true,"dcaOverdue":true,"recurringExpenseOverdue":true,"unmatchedTransferStuck":true,"statementCoverageGap":true,"failedImportRow":true,"settlementNotClosed":true,"dividendReceived":true,"uncategorizedPileup":true,"bigPortfolioMove":true,"cashBufferLow":true,"creditUtilizationHigh":true,"fuelReceiptMissing":true,"savingsGrowth":true,"savingsStagnant":true,"savingsGoalReached":true,"recurringDetected":true}';

UPDATE "User" SET "notificationPreferences" = "notificationPreferences" || '{"recurringDetected":true}'::jsonb;
