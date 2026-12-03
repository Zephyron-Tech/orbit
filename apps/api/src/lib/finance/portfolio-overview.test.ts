import { describe, expect, it } from 'vitest';

import { Prisma } from '@orbit-api/lib/generated/prisma/client';

import { buildPortfolioHistory } from './portfolio-overview';

const d = (value: string | null) => (value === null ? null : new Prisma.Decimal(value));
const snap = (accountId: string, at: string, value: string | null, pnl: string | null) => ({ accountId, capturedAt: new Date(at), valueCzk: d(value), pnlCzk: d(pnl) });

describe('buildPortfolioHistory', () => {
  it('sums each account’s latest snapshot per day', () => {
    const points = buildPortfolioHistory([
      snap('a', '2026-11-01T10:00:00Z', '1000', '0'),
      snap('a', '2026-11-01T22:00:00Z', '1100', '100'),
      snap('b', '2026-11-02T23:59:59Z', '500', '-20'),
      snap('a', '2026-11-03T23:59:59Z', '1200', '200'),
    ]);

    expect(points).toEqual([
      { day: '2026-11-01', valueCzk: '1100.00', depositedCzk: '1000.00' },
      { day: '2026-11-02', valueCzk: '1600.00', depositedCzk: '1520.00' },
      { day: '2026-11-03', valueCzk: '1700.00', depositedCzk: '1520.00' },
    ]);
  });

  it('treats an unknown result as all paid in and skips values without CZK', () => {
    const points = buildPortfolioHistory([snap('a', '2026-11-01T12:00:00Z', '300', null), snap('b', '2026-11-01T12:00:00Z', null, '5')]);

    expect(points).toEqual([{ day: '2026-11-01', valueCzk: '300.00', depositedCzk: '300.00' }]);
  });
});
