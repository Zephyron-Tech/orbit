import { describe, expect, it } from 'vitest';

import { Prisma } from '@orbit-api/lib/generated/prisma/client';

import { calculateInvestmentResult } from './investment-result';

const D = (value: string): Prisma.Decimal => new Prisma.Decimal(value);
const day = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);

describe('calculateInvestmentResult', () => {
  it('does not count a fresh deposit as profit', () => {
    const movements = [{ date: day('2026-11-05'), amountCzk: D('10000') }, { date: day('2026-11-12'), amountCzk: D('1000') }];
    const result = calculateInvestmentResult(D('11000'), movements, day('2026-11-12'));

    expect(result.netDeposits.toString()).toBe('11000');
    expect(result.result.toString()).toBe('0');
  });

  it('reports a real gain and its percentage', () => {
    const result = calculateInvestmentResult(D('10500'), [{ date: day('2026-11-05'), amountCzk: D('10000') }], day('2026-11-20'));

    expect(result.result.toString()).toBe('500');
    expect(result.resultPercent?.toString()).toBe('5');
  });

  it('judges an old snapshot only against deposits made by then', () => {
    const movements = [{ date: day('2026-11-05'), amountCzk: D('10000') }, { date: day('2026-11-12'), amountCzk: D('1000') }];
    const result = calculateInvestmentResult(D('10100'), movements, day('2026-11-06'));

    expect(result.netDeposits.toString()).toBe('10000');
    expect(result.result.toString()).toBe('100');
  });

  it('subtracts withdrawals and has no percentage without deposits', () => {
    expect(calculateInvestmentResult(D('900'), [{ date: day('2026-11-05'), amountCzk: D('1000') }, { date: day('2026-11-06'), amountCzk: D('-200') }], day('2026-11-07')).result.toString()).toBe('100');
    expect(calculateInvestmentResult(D('5'), [], day('2026-11-07')).resultPercent).toBeNull();
  });
});
