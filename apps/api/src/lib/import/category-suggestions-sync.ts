import { prisma } from '@orbit-api/lib/db/prisma';
import { learningKey } from '@orbit-api/lib/finance/auto-categorize';
import { acceptedSuggestion, autoAppliesSuggestion, isSuggestibleCategory } from '@orbit-api/lib/finance/category-suggestions';
import { Prisma } from '@orbit-api/lib/generated/prisma/client';

import { counterAccountFromRaw } from './internal-transfers';

/**
 * Database side of the local-model categorizer. The bot pulls a queue of
 * uncategorized expenses with the household's categories and examples, asks
 * its model, and posts the answers back.
 */

const QUEUE_ELIGIBLE = {
  kind: 'NORMAL' as const,
  categoryId: null,
  suggestedAt: null,
  settlementId: null,
  amountCzk: { lt: 0 },
  account: { type: { not: 'INVESTMENT' as const } },
};

/** Examples are distinct merchants; this many is enough context for the model. */
const MAX_EXAMPLES = 80;

export interface SuggestionQueue {
  categories: { key: string; name: string }[];
  examples: { merchant: string; categoryKey: string }[];
  transactions: { id: string; date: string; amount: string; currency: string; merchant: string | null; description: string | null; notes: string | null }[];
}

export async function loadSuggestionQueue(limit: number): Promise<SuggestionQueue> {
  const [categories, history, rows] = await Promise.all([
    prisma.category.findMany({ where: { isActive: true }, select: { key: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.transaction.findMany({
      where: { kind: 'NORMAL', amountCzk: { lt: 0 }, merchant: { not: null }, category: { isActive: true } },
      select: { merchant: true, rawData: true, category: { select: { key: true } } },
      orderBy: { date: 'desc' },
      take: 1000,
    }),
    prisma.transaction.findMany({
      where: QUEUE_ELIGIBLE,
      select: { id: true, date: true, amount: true, currency: true, merchant: true, description: true, notes: true },
      orderBy: { date: 'desc' },
      take: limit,
    }),
  ]);

  const examples = new Map<string, { merchant: string; categoryKey: string }>();
  for (const row of history) {
    if (!row.merchant || !row.category || !isSuggestibleCategory(row.category.key)) continue;
    const key = learningKey(row.merchant, counterAccountFromRaw(row.rawData));
    if (!key || key.startsWith('UCET ') || examples.has(key)) continue;
    examples.set(key, { merchant: row.merchant.replace(/\s+/g, ' ').trim(), categoryKey: row.category.key });
    if (examples.size >= MAX_EXAMPLES) break;
  }

  return {
    categories: categories.filter((category) => isSuggestibleCategory(category.key)),
    examples: [...examples.values()],
    transactions: rows.map((row) => ({ ...row, date: row.date.toISOString().slice(0, 10), amount: row.amount.toString() })),
  };
}

export interface SuggestionInput {
  id: string;
  categoryKey: string | null;
  confidence: number;
  reason: string | null;
}

export async function saveSuggestions(items: readonly SuggestionInput[]): Promise<{ suggested: number; skipped: number }> {
  const categories = await prisma.category.findMany({ where: { isActive: true }, select: { id: true, key: true } });
  const idByKey = new Map(categories.map((category) => [category.key, category.id]));
  const now = new Date();
  let suggested = 0;

  for (const item of items) {
    const categoryId = acceptedSuggestion(item, idByKey);
    const { count } = await prisma.transaction.updateMany({
      where: { id: item.id, categoryId: null },
      data: {
        suggestedAt: now,
        suggestedCategoryId: categoryId,
        suggestionConfidence: categoryId ? new Prisma.Decimal(Math.min(item.confidence, 1).toFixed(2)) : null,
        suggestionReason: categoryId ? (item.reason?.trim().slice(0, 200) ?? null) : null,
        // The suggestion fields stay filled, so the row still shows it was the model's call.
        ...(categoryId && autoAppliesSuggestion(item.confidence) ? { categoryId } : {}),
      },
    });
    if (count > 0 && categoryId) suggested += 1;
  }

  return { suggested, skipped: items.length - suggested };
}
