/**
 * Rules for the category suggestions the Mac mini's local model sends back
 * (mac-automation `orbit-categorizer`). A confident suggestion is applied as
 * the category straight away; a weaker one is only shown next to the empty
 * category for a person to accept.
 */

/** Below this the model is guessing; the row is marked as asked and left alone. */
export const MIN_SUGGESTION_CONFIDENCE = 0.7;

/** From this confidence on the model's answer becomes the category without a person confirming it. */
export const AUTO_APPLY_CONFIDENCE = 0.9;

export function autoAppliesSuggestion(confidence: number): boolean {
  return confidence >= AUTO_APPLY_CONFIDENCE;
}

/**
 * Categories the model may propose. Income, transfers and one-off events need
 * the person's knowledge of what happened, not a merchant name.
 */
const NON_SUGGESTIBLE_KEYS = new Set(['income', 'one_time_income', 'interest', 'rewards', 'dividends', 'transfer', 'uncategorized']);

export function isSuggestibleCategory(key: string): boolean {
  return !NON_SUGGESTIBLE_KEYS.has(key);
}

export interface IncomingSuggestion {
  categoryKey: string | null;
  confidence: number;
}

/** The category id to store as the suggestion, or null to only mark the row as asked. */
export function acceptedSuggestion(suggestion: IncomingSuggestion, categoryIdByKey: ReadonlyMap<string, string>): string | null {
  if (!suggestion.categoryKey || suggestion.confidence < MIN_SUGGESTION_CONFIDENCE) return null;
  if (!isSuggestibleCategory(suggestion.categoryKey)) return null;
  return categoryIdByKey.get(suggestion.categoryKey) ?? null;
}
