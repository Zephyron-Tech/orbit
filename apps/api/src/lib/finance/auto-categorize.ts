import { normalizeMerchant } from './idempotency';

/**
 * Categorizes ordinary ledger rows without a person having to.
 *
 * Two sources, in this order:
 * 1. A household `CategoryRule`: the normalized merchant/description contains
 *    the rule's pattern. Explicit, so it also outranks the bank's own category
 *    on freshly imported rows.
 * 2. Learned history: a merchant whose categorized rows all agree on one
 *    category (at least `MIN_LEARNED_EVIDENCE` of them) passes it on to its
 *    uncategorized rows. One disagreeing row stops the learning: two
 *    categories for one merchant means a person has to decide, not Orbit.
 *
 * Learned history only ever fills an empty category. Nothing here touches a
 * transfer, a settled row or a split parent; the caller filters those out.
 */

export const MIN_LEARNED_EVIDENCE = 2;

/**
 * Bank labels that stand in for a missing counterparty. Many unrelated
 * payments share them, so agreeing history says nothing about the next one.
 */
const GENERIC_MERCHANTS = new Set([
  'OKAMZITA UHRADA',
  'PLATBA KARTOU',
  'TRVALY PRIK K UHRADE',
  'PRIKAZ K UHRADE',
  'DOMACI PRIKAZ',
  'PREVOD',
]);

/** Categories that describe one event, never a merchant's habit. */
const NON_LEARNABLE_CATEGORY_KEYS = new Set(['one_time_income', 'transfer', 'uncategorized']);

export interface CategoryRuleInput {
  pattern: string;
  categoryId: string;
}

export interface CategorizedRow {
  merchant: string | null;
  categoryId: string;
  categoryKey: string;
}

export interface CategorizationTarget {
  id: string;
  merchant: string | null;
  description: string | null;
  categoryId: string | null;
  /** True for rows of the import being processed: an explicit rule may replace the bank's category on them. */
  fresh: boolean;
}

export function ruleHaystack(merchant: string | null, description: string | null): string {
  return ` ${normalizeMerchant(`${merchant ?? ''} ${description ?? ''}`)} `;
}

/** Longest pattern wins, so "ALZA CZ" beats "ALZA" when both exist. */
export function matchCategoryRule(rules: readonly CategoryRuleInput[], merchant: string | null, description: string | null): string | null {
  const haystack = ruleHaystack(merchant, description);
  let best: CategoryRuleInput | null = null;

  for (const rule of rules) {
    const pattern = normalizeMerchant(rule.pattern);
    if (!pattern || !haystack.includes(` ${pattern} `)) continue;
    if (!best || pattern.length > normalizeMerchant(best.pattern).length) best = rule;
  }

  return best?.categoryId ?? null;
}

/** Merchant key -> category, for merchants whose history agrees. */
export function learnMerchantCategories(history: readonly CategorizedRow[]): Map<string, string> {
  const votes = new Map<string, { categoryId: string; count: number } | 'conflict'>();

  for (const row of history) {
    if (NON_LEARNABLE_CATEGORY_KEYS.has(row.categoryKey)) continue;
    const key = normalizeMerchant(row.merchant);
    if (!key || GENERIC_MERCHANTS.has(key)) continue;
    const previous = votes.get(key);
    if (previous === 'conflict') continue;
    if (previous && previous.categoryId !== row.categoryId) {
      votes.set(key, 'conflict');
      continue;
    }
    votes.set(key, { categoryId: row.categoryId, count: (previous?.count ?? 0) + 1 });
  }

  const learned = new Map<string, string>();
  for (const [key, vote] of votes) {
    if (vote !== 'conflict' && vote.count >= MIN_LEARNED_EVIDENCE) learned.set(key, vote.categoryId);
  }

  return learned;
}

/** Row id -> category to write. Rows that would keep their category are left out. */
export function planCategorization(
  targets: readonly CategorizationTarget[],
  rules: readonly CategoryRuleInput[],
  learned: ReadonlyMap<string, string>,
): Map<string, string> {
  const plan = new Map<string, string>();

  for (const target of targets) {
    if (target.categoryId !== null && !target.fresh) continue;
    const ruled = matchCategoryRule(rules, target.merchant, target.description);
    const next = ruled ?? (target.categoryId === null ? (learned.get(normalizeMerchant(target.merchant)) ?? null) : null);
    if (next && next !== target.categoryId) plan.set(target.id, next);
  }

  return plan;
}
