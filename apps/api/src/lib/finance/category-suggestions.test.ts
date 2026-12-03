import { describe, expect, it } from 'vitest';

import { acceptedSuggestion, autoAppliesSuggestion, isSuggestibleCategory } from './category-suggestions';

const ids = new Map([
  ['shopping', 'cat-shopping'],
  ['income', 'cat-income'],
]);

describe('acceptedSuggestion', () => {
  it('keeps a confident suggestion of a known spending category', () => {
    expect(acceptedSuggestion({ categoryKey: 'shopping', confidence: 0.8 }, ids)).toBe('cat-shopping');
  });

  it('drops a guess below the confidence floor', () => {
    expect(acceptedSuggestion({ categoryKey: 'shopping', confidence: 0.5 }, ids)).toBeNull();
  });

  it('drops an unknown key and an explicit "unknown" answer', () => {
    expect(acceptedSuggestion({ categoryKey: 'gadgets', confidence: 0.9 }, ids)).toBeNull();
    expect(acceptedSuggestion({ categoryKey: null, confidence: 0 }, ids)).toBeNull();
  });

  it('never suggests income or transfer categories', () => {
    expect(acceptedSuggestion({ categoryKey: 'income', confidence: 1 }, ids)).toBeNull();
    expect(isSuggestibleCategory('transfer')).toBe(false);
    expect(isSuggestibleCategory('fuel')).toBe(true);
  });
});

describe('autoAppliesSuggestion', () => {
  it('applies a confident answer and leaves a weaker one for a person', () => {
    expect(autoAppliesSuggestion(0.95)).toBe(true);
    expect(autoAppliesSuggestion(0.9)).toBe(true);
    expect(autoAppliesSuggestion(0.8)).toBe(false);
  });
});
