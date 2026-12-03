import { Prisma } from '@orbit-api/lib/generated/prisma/client';

export interface OverviewSnapshot {
  accountId: string;
  capturedAt: Date;
  /** Value in CZK; a snapshot without one is left out of the totals. */
  valueCzk: Prisma.Decimal | null;
  /** Profit or loss in CZK at that moment, or null when unknown. */
  pnlCzk: Prisma.Decimal | null;
}

export interface OverviewPoint {
  day: string;
  valueCzk: string;
  /** What the value is made of in cash paid in: value minus profit. */
  depositedCzk: string;
}

/**
 * The whole portfolio day by day: each account's latest snapshot as of the
 * day, summed. An account counts from its first snapshot on. An account whose
 * result is unknown counts its whole value as paid in, so it never shows as
 * profit or loss.
 */
export function buildPortfolioHistory(snapshots: readonly OverviewSnapshot[]): OverviewPoint[] {
  const sorted = snapshots.filter((snapshot) => snapshot.valueCzk !== null).sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime());
  const latest = new Map<string, OverviewSnapshot>();
  const points: OverviewPoint[] = [];

  const close = (day: string): void => {
    let value = new Prisma.Decimal(0);
    let pnl = new Prisma.Decimal(0);
    for (const snapshot of latest.values()) {
      value = value.plus(snapshot.valueCzk ?? 0);
      pnl = pnl.plus(snapshot.pnlCzk ?? 0);
    }
    points.push({ day, valueCzk: value.toFixed(2), depositedCzk: value.minus(pnl).toFixed(2) });
  };

  let currentDay: string | null = null;
  for (const snapshot of sorted) {
    const day = snapshot.capturedAt.toISOString().slice(0, 10);
    if (currentDay !== null && day !== currentDay) close(currentDay);
    currentDay = day;
    latest.set(snapshot.accountId, snapshot);
  }
  if (currentDay !== null) close(currentDay);

  return points;
}
