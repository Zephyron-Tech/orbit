import { describe, expect, it } from 'vitest';

import { learnMerchantCategories, matchCategoryRule, planCategorization } from './auto-categorize';

const rules = [
  { pattern: 'ALZA', categoryId: 'shopping' },
  { pattern: '250KC PRAHA', categoryId: 'sport' },
  { pattern: 'SUBRT ZBRANE', categoryId: 'sport' },
];

describe('matchCategoryRule', () => {
  it('matches on whole words, ignoring diacritics, case and spacing', () => {
    expect(matchCategoryRule(rules, 'ALZA.CZ A.S. PRAGUE CZ', null)).toBe('shopping');
    expect(matchCategoryRule(rules, '250KC                  PRAHA         CZ', null)).toBe('sport');
    expect(matchCategoryRule(rules, 'Šubrt - zbraně a střel', null)).toBe('sport');
  });

  it('does not match inside a longer word', () => {
    expect(matchCategoryRule(rules, 'ALZAMART', null)).toBeNull();
  });

  it('prefers the longest pattern', () => {
    expect(matchCategoryRule([...rules, { pattern: 'ALZA CZ A S', categoryId: 'electronics' }], 'ALZA.CZ A.S. PRAGUE CZ', null)).toBe('electronics');
  });

  it('also reads the description and the counterparty account', () => {
    expect(matchCategoryRule(rules, 'Platba kartou', 'ALZA.CZ PRAGUE')).toBe('shopping');
    expect(matchCategoryRule([{ pattern: '266432601 2010', categoryId: 'net' }], 'TRVALÝ PŘÍK.K ÚHRADĚ', null, '266432601/2010')).toBe('net');
  });
});

describe('learnMerchantCategories', () => {
  it('learns a merchant once enough rows agree', () => {
    const learned = learnMerchantCategories([
      { merchant: 'PILSFREE', categoryId: 'subs', categoryKey: 'subscriptions', counterAccount: null },
      { merchant: 'PilsFree', categoryId: 'subs', categoryKey: 'subscriptions', counterAccount: null },
      { merchant: 'KAUFLAND', categoryId: 'food', categoryKey: 'groceries', counterAccount: null },
    ]);
    expect(learned.get('PILSFREE')).toBe('subs');
    expect(learned.has('KAUFLAND')).toBe(false);
  });

  it('refuses to learn a merchant whose history disagrees', () => {
    const learned = learnMerchantCategories([
      { merchant: 'VANDLICKOVA JANA', categoryId: 'gift', categoryKey: 'income', counterAccount: null },
      { merchant: 'VANDLICKOVA JANA', categoryId: 'gift', categoryKey: 'income', counterAccount: null },
      { merchant: 'VANDLICKOVA JANA', categoryId: 'food', categoryKey: 'groceries', counterAccount: null },
    ]);
    expect(learned.has('VANDLICKOVA JANA')).toBe(false);
  });

  it('learns a generic bank label by its counterparty account instead', () => {
    const learned = learnMerchantCategories([
      { merchant: 'TRVALÝ PŘÍK.K ÚHRADĚ', counterAccount: '670100-2205220540/6210', categoryId: 'home', categoryKey: 'housing' },
      { merchant: 'OKAMŽITÁ ÚHRADA', counterAccount: '670100-2205220540/6210', categoryId: 'home', categoryKey: 'housing' },
    ]);
    expect(planCategorization(
      [{ id: 'rent', merchant: 'TRVALÝ PŘÍK.K ÚHRADĚ', description: null, counterAccount: '670100-2205220540/6210', categoryId: null, fresh: false }],
      [],
      learned,
    ).get('rent')).toBe('home');
  });

  it('ignores generic bank labels and one-off categories', () => {
    const learned = learnMerchantCategories([
      { merchant: 'OKAMŽITÁ ÚHRADA', categoryId: 'subs', categoryKey: 'subscriptions', counterAccount: null },
      { merchant: 'OKAMŽITÁ ÚHRADA', categoryId: 'subs', categoryKey: 'subscriptions', counterAccount: null },
      { merchant: 'JOSEF FRYDL', categoryId: 'once', categoryKey: 'one_time_income', counterAccount: null },
      { merchant: 'JOSEF FRYDL', categoryId: 'once', categoryKey: 'one_time_income', counterAccount: null },
    ]);
    expect(learned.size).toBe(0);
  });
});

describe('planCategorization', () => {
  const learned = new Map([['PILSFREE', 'subs']]);

  it('fills empty categories from rules first, then from history', () => {
    const plan = planCategorization(
      [
        { id: 'a', merchant: 'ALZA.CZ PRAGUE CZ', description: null, counterAccount: null, categoryId: null, fresh: false },
        { id: 'b', merchant: 'PILSFREE', description: null, counterAccount: null, categoryId: null, fresh: false },
        { id: 'c', merchant: 'UNKNOWN', description: null, counterAccount: null, categoryId: null, fresh: false },
      ],
      rules,
      learned,
    );
    expect(Object.fromEntries(plan)).toEqual({ a: 'shopping', b: 'subs' });
  });

  it('lets a rule replace the bank category only on freshly imported rows', () => {
    const plan = planCategorization(
      [
        { id: 'fresh', merchant: 'ALZA.CZ PRAGUE CZ', description: null, counterAccount: null, categoryId: 'housing', fresh: true },
        { id: 'old', merchant: 'ALZA.CZ PRAGUE CZ', description: null, counterAccount: null, categoryId: 'housing', fresh: false },
        { id: 'learned', merchant: 'PILSFREE', description: null, counterAccount: null, categoryId: 'housing', fresh: true },
      ],
      rules,
      learned,
    );
    expect(Object.fromEntries(plan)).toEqual({ fresh: 'shopping' });
  });
});
