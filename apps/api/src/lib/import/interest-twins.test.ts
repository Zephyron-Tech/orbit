import { describe, expect, it } from 'vitest';

import { findInterestTwins } from './interest-twins';

const row = (date: string, amount: string, merchant: string) => ({ date: new Date(`${date}T00:00:00.000Z`), amount, merchant });

describe('findInterestTwins', () => {
  it('skips a statement gross and tax pair when the net interest is already there', () => {
    const skip = findInterestTwins(
      [row('2026-11-30', '484.50', 'KREDITNÍ ÚROKY'), row('2026-11-30', '-72.68', 'Daň z úroku'), row('2026-11-30', '-100', 'Albert')],
      [row('2026-11-30', '411.82', 'KREDITNÍ ÚROKY ')],
    );

    expect([...skip].sort()).toEqual([0, 1]);
  });

  it('skips a net interest row when its gross and tax are already there', () => {
    const skip = findInterestTwins([row('2026-10-30', '0.18', 'KREDITNÍ ÚROKY ')], [row('2026-10-30', '0.21', 'KREDITNÍ ÚROKY'), row('2026-10-30', '-0.03', 'Daň z úroku')]);

    expect([...skip]).toEqual([0]);
  });

  it('keeps interest whose amount does not match', () => {
    const skip = findInterestTwins(
      [row('2026-11-30', '484.50', 'KREDITNÍ ÚROKY'), row('2026-11-30', '-72.68', 'Daň z úroku')],
      [row('2026-10-30', '508.94', 'KREDITNÍ ÚROKY')],
    );

    expect(skip.size).toBe(0);
  });
});
