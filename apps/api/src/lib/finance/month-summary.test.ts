import { describe, expect, it } from 'vitest';

import { Prisma } from '@orbit-api/lib/generated/prisma/client';

import { summarizeMonth, type SummaryTransaction } from './month-summary';

const NAMES: Record<string, string> = { income: 'Příjmy', one_time_income: 'Jednorázový příjem', interest: 'Úroky', rewards: 'Odměny', sport: 'Sport', shopping: 'Nákupy', housing: 'Bydlení', transfer: 'Převody' };

function row(amount: string, categoryKey: string | null, extra: Partial<SummaryTransaction> = {}): SummaryTransaction {
  return {
    date: new Date('2026-11-10T00:00:00Z'),
    kind: 'NORMAL',
    amountCzk: new Prisma.Decimal(amount),
    accountIsInvestment: false,
    categoryKey,
    categoryName: categoryKey ? (NAMES[categoryKey] ?? categoryKey) : null,
    partnerIsInvestment: null,
    ...extra,
  };
}

describe('summarizeMonth', () => {
  const november = [
    row('53179', 'income'),
    row('9500', 'income'),
    row('30000', 'one_time_income'),
    row('509', 'interest'),
    row('160', 'rewards'),
    row('12000', null),
    row('-18200', 'housing'),
    row('-32521', 'sport'),
    row('-9000', 'shopping'),
    row('2584', 'shopping'),
    row('-1500', null),
    row('-7000', 'transfer', { kind: 'INTERNAL_TRANSFER', partnerIsInvestment: true }),
    row('-30000', 'transfer', { kind: 'INTERNAL_TRANSFER', partnerIsInvestment: false }),
    row('-2438.6', null, { kind: 'PENDING_TRANSFER' }),
    row('7000', 'transfer', { kind: 'INTERNAL_TRANSFER', accountIsInvestment: true, partnerIsInvestment: false }),
    row('120', 'dividends', { accountIsInvestment: true }),
  ];

  it('splits income by kind and ignores transfers and investment accounts', () => {
    const summary = summarizeMonth(november, [], 0);
    expect(summary.income.regular.toString()).toBe('62679');
    expect(summary.income.oneTime.toString()).toBe('30000');
    expect(summary.income.interest.toString()).toBe('669');
    expect(summary.income.other.toString()).toBe('12000');
    expect(summary.income.total.toString()).toBe('105348');
  });

  it('nets a refund against its category instead of counting it as income', () => {
    const summary = summarizeMonth(november, [], 0);
    const shopping = summary.expenses.byCategory.find((entry) => entry.key === 'shopping');
    expect(shopping?.amount.toString()).toBe('6416');
    expect(summary.expenses.total.toString()).toBe('58637');
    expect(summary.expenses.byCategory.map((entry) => entry.name)).toEqual(['Sport', 'Bydlení', 'Nákupy', 'Bez kategorie']);
  });

  it('counts money sent to investment accounts, including pending broker deposits', () => {
    expect(summarizeMonth(november, [], 0).invested.toString()).toBe('9438.6');
  });

  it('reports the savings rate with and without one-off income', () => {
    const summary = summarizeMonth(november, [], 0);
    expect(summary.net.toString()).toBe('46711');
    expect(summary.savingsRate?.toFixed(1)).toBe('44.3');
    expect(summary.recurringSavingsRate?.toFixed(1)).toBe('22.2');
  });

  it('compares each category with its average over the previous months', () => {
    const history = [row('-249', 'sport'), row('-249', 'sport'), row('-18200', 'housing'), row('-18200', 'housing'), row('-18200', 'housing')];
    const summary = summarizeMonth(november, history, 3);
    expect(summary.expenses.byCategory.find((entry) => entry.key === 'sport')?.average?.toString()).toBe('166');
    expect(summary.expenses.byCategory.find((entry) => entry.key === 'housing')?.average?.toString()).toBe('18200');
    expect(summarizeMonth(november, [], 0).expenses.byCategory[0]?.average).toBeNull();
  });

  it('has no savings rate without income', () => {
    expect(summarizeMonth([row('-100', 'sport')], [], 0).savingsRate).toBeNull();
  });
});
