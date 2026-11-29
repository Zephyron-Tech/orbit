import { prisma } from '@orbit-api/lib/db/prisma';
import { learnMerchantCategories, planCategorization } from '@orbit-api/lib/finance/auto-categorize';

import { counterAccountFromRaw } from './internal-transfers';

/**
 * Database-facing wrapper around `lib/finance/auto-categorize.ts`. Safe to run
 * after every import and from cron: it only fills empty categories, except on
 * the rows of `importBatchId`, where an explicit household rule may replace
 * the category the bank supplied a moment ago.
 */
export async function autoCategorize(options: { importBatchId?: string | null } = {}): Promise<{ categorized: number }> {
  const eligible = { kind: 'NORMAL' as const, settlementId: null, parentId: null };
  const [rules, history, targets] = await Promise.all([
    prisma.categoryRule.findMany({ where: { category: { isActive: true } }, select: { pattern: true, categoryId: true } }),
    prisma.transaction.findMany({
      where: { ...eligible, categoryId: { not: null }, category: { isActive: true } },
      select: { merchant: true, rawData: true, categoryId: true, category: { select: { key: true } } },
    }),
    prisma.transaction.findMany({
      where: {
        ...eligible,
        OR: [{ categoryId: null }, ...(options.importBatchId ? [{ importBatchId: options.importBatchId }] : [])],
      },
      select: { id: true, merchant: true, description: true, rawData: true, categoryId: true, importBatchId: true },
    }),
  ]);

  const learned = learnMerchantCategories(
    history.flatMap((row) => (row.categoryId && row.category ? [{ merchant: row.merchant, counterAccount: counterAccountFromRaw(row.rawData), categoryId: row.categoryId, categoryKey: row.category.key }] : [])),
  );
  const plan = planCategorization(
    targets.map((row) => ({ ...row, counterAccount: counterAccountFromRaw(row.rawData), fresh: options.importBatchId != null && row.importBatchId === options.importBatchId })),
    rules,
    learned,
  );

  const byCategory = new Map<string, string[]>();
  for (const [id, categoryId] of plan) byCategory.set(categoryId, [...(byCategory.get(categoryId) ?? []), id]);
  for (const [categoryId, ids] of byCategory) {
    await prisma.transaction.updateMany({ where: { id: { in: ids }, ...eligible }, data: { categoryId } });
  }

  return { categorized: plan.size };
}
