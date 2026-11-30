-- AlterTable
ALTER TABLE "Account" ADD COLUMN "paymentAccount" TEXT,
ADD COLUMN "paymentReferences" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Transfer" ADD COLUMN "counterpartAccountId" TEXT;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_counterpartAccountId_fkey" FOREIGN KEY ("counterpartAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A credit-card payoff matched by Variabilní symbol was written as a
-- one-leg Transfer; name its card so the orphan cleanup stops releasing it.
UPDATE "Transfer" t SET "counterpartAccountId" = a.id
FROM "Transaction" leg, "Account" a
WHERE leg."transferId" = t.id
  AND a.type = 'CREDIT'
  AND (SELECT COUNT(*) FROM "Transaction" l WHERE l."transferId" = t.id) = 1
  AND a."externalId" IS NOT NULL
  AND leg."rawData"->>'Variabilní Symbol' = a."externalId";
