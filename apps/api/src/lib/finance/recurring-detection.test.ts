import { describe, expect, it } from 'vitest';

import { dayDistance, detectRecurringSeries, similarAmount, type DetectionRow } from './recurring-detection';

const TODAY = new Date('2026-12-03T00:00:00Z');
let counter = 0;

function row(date: string, amount: number, overrides: Partial<DetectionRow> = {}): DetectionRow {
  counter += 1;
  return {
    id: `t${counter}`,
    kind: 'EXPENSE',
    accountId: 'main',
    targetAccountId: null,
    groupKey: 'SPOTIFY',
    label: 'Spotify',
    date: new Date(`${date}T00:00:00Z`),
    amount,
    categoryId: 'subscriptions',
    ...overrides,
  };
}

describe('dayDistance', () => {
  it('wraps around the month end', () => {
    expect(dayDistance(new Date('2026-10-30T00:00:00Z'), new Date('2026-11-01T00:00:00Z'))).toBe(2);
  });

  it('treats the last day of a short and a long month as the same day', () => {
    expect(dayDistance(new Date('2026-11-30T00:00:00Z'), new Date('2026-10-31T00:00:00Z'))).toBe(0);
  });
});

describe('similarAmount', () => {
  it('allows ten percent', () => {
    expect(similarAmount(732, 751)).toBe(true);
    expect(similarAmount(1000, 1200)).toBe(false);
  });

  it('keeps small amounts tight', () => {
    expect(similarAmount(51.8, 61.6)).toBe(false);
  });
});

describe('detectRecurringSeries', () => {
  it('finds a payment repeated in two consecutive months', () => {
    const [series] = detectRecurringSeries([row('2026-10-20', 169), row('2026-11-20', 169)], TODAY);
    expect(series).toMatchObject({ kind: 'EXPENSE', amount: 169, dueDay: 20, categoryId: 'subscriptions' });
    expect(series?.occurrences.map((item) => item.id)).toHaveLength(2);
  });

  it('needs a third month when a month was skipped', () => {
    expect(detectRecurringSeries([row('2026-09-24', 249), row('2026-11-26', 249)], TODAY)).toEqual([]);
    expect(detectRecurringSeries([row('2026-07-24', 249), row('2026-09-24', 249), row('2026-11-26', 249)], TODAY)).toHaveLength(1);
  });

  it('ignores a series that stopped', () => {
    expect(detectRecurringSeries([row('2026-08-20', 169), row('2026-09-20', 169)], TODAY)).toEqual([]);
  });

  it('ignores the same counterparty on a different day of the month', () => {
    expect(detectRecurringSeries([row('2026-10-02', 169), row('2026-11-20', 169)], TODAY)).toEqual([]);
  });

  it('ignores a shop visited many times a month', () => {
    const visits = ['2026-10-03', '2026-10-10', '2026-10-17', '2026-11-03', '2026-11-10', '2026-11-17'].map((date) => row(date, 500, { groupKey: 'ALBERT' }));
    expect(detectRecurringSeries(visits, TODAY)).toEqual([]);
  });

  it('keeps accounts and kinds apart', () => {
    const rows = [row('2026-10-20', 169), row('2026-11-20', 169, { accountId: 'card' })];
    expect(detectRecurringSeries(rows, TODAY)).toEqual([]);
  });

  it('puts a month-end fee on day 31', () => {
    const [series] = detectRecurringSeries([row('2026-09-30', 169), row('2026-10-31', 169), row('2026-11-30', 169)], TODAY);
    expect(series?.dueDay).toBe(31);
  });

  it('uses the median of recent amounts', () => {
    const [series] = detectRecurringSeries([row('2026-09-07', 49492, { kind: 'INCOME' }), row('2026-10-07', 49769, { kind: 'INCOME' }), row('2026-11-06', 53179, { kind: 'INCOME' })], TODAY);
    expect(series).toMatchObject({ kind: 'INCOME', amount: 49769, dueDay: 7 });
  });
});
