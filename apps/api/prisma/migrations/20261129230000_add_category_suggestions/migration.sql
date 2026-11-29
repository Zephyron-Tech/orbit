-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN "suggestedCategoryId" TEXT,
ADD COLUMN "suggestionConfidence" DECIMAL(3,2),
ADD COLUMN "suggestionReason" TEXT,
ADD COLUMN "suggestedAt" TIMESTAMP(3);

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_suggestedCategoryId_fkey" FOREIGN KEY ("suggestedCategoryId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;
