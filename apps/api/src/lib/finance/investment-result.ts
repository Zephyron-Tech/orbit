import { Prisma } from '@orbit-api/lib/generated/prisma/client';

/**
 * Result of a brokerage account without a provider API (Portu): what the
 * account is worth now against the cash actually paid in. Comparing value with
 * net deposits is what keeps a fresh deposit from showing up as profit. Pure.
 */

const ZERO = new Prisma.Decimal(0);

export interface DepositMovement {
  date: Date;
  /** Signed, CZK: deposit positive, withdrawal negative. */
  amountCzk: Prisma.Decimal;
}

export interface InvestmentResult {
  netDeposits: Prisma.Decimal;
  /** value − netDeposits; negative is a loss. */
  result: Prisma.Decimal;
  /** result / netDeposits × 100, or null when nothing has been paid in. */
  resultPercent: Prisma.Decimal | null;
}

/** Net deposits up to and including `asOf`, so an older snapshot is never judged against later deposits. */
export function calculateInvestmentResult(value: Prisma.Decimal, movements: readonly DepositMovement[], asOf: Date): InvestmentResult {
  const netDeposits = movements
    .filter((movement) => movement.date.getTime() <= asOf.getTime())
    .reduce((sum, movement) => sum.plus(movement.amountCzk), ZERO);
  const result = value.minus(netDeposits);

  return {
    netDeposits,
    result,
    resultPercent: netDeposits.isPositive() && !netDeposits.isZero() ? result.dividedBy(netDeposits).times(100) : null,
  };
}
