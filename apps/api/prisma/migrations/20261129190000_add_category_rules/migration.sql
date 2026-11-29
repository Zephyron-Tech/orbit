-- CreateTable
CREATE TABLE "CategoryRule" (
    "id" TEXT NOT NULL,
    "pattern" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CategoryRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CategoryRule_pattern_key" ON "CategoryRule"("pattern");

-- AddForeignKey
ALTER TABLE "CategoryRule" ADD CONSTRAINT "CategoryRule_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- New stable categories: cash withdrawals, sport, bank rewards.
INSERT INTO "Category" ("id", "key", "name", "icon", "isActive", "defaultIsShared", "createdAt", "updatedAt") VALUES
  (gen_random_uuid()::text, 'cash', 'Hotovost', 'wallet', true, false, now(), now()),
  (gen_random_uuid()::text, 'sport', 'Sport', 'dumbbell', true, false, now(), now()),
  (gen_random_uuid()::text, 'rewards', 'Odměny', 'award', true, false, now(), now())
ON CONFLICT DO NOTHING;
