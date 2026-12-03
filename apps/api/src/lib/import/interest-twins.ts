import { toMinorUnits } from '@orbit-api/lib/finance/idempotency';

/**
 * Moneta books month-end interest twice over, in two shapes. The statement
 * PDF lists the gross interest and the withheld tax as two rows; the CSV
 * export and the live sync carry one row with the net amount. Same money, so
 * whichever arrives second must not be added: the account would grow by the
 * interest twice.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
export const WINDOW_DAYS = 3;

export function isInterestRow(merchant: string | null | undefined): boolean {
  return /kreditn[ií]\s+[uú]rok/i.test(merchant ?? '');
}

export function isInterestTaxRow(merchant: string | null | undefined): boolean {
  return /da[nň]\s+z\s+[uú]rok/i.test(merchant ?? '');
}

export interface InterestRow {
  date: Date;
  amount: string;
  merchant: string | null;
}

const minor = (amount: string): number => Number(toMinorUnits(amount));
const days = (a: Date, b: Date): number => Math.abs(a.getTime() - b.getTime()) / DAY_MS;

/**
 * Indexes of incoming rows already recorded in the other shape: a gross and
 * tax pair whose net is an existing interest row, or a net interest row whose
 * gross and tax are both already there.
 */
export function findInterestTwins(incoming: readonly InterestRow[], existing: readonly InterestRow[]): Set<number> {
  const skip = new Set<number>();
  const used = new Set<number>();
  const existingInterest = existing.map((row, index) => ({ row, index })).filter(({ row }) => isInterestRow(row.merchant));
  const existingTax = existing.map((row, index) => ({ row, index })).filter(({ row }) => isInterestTaxRow(row.merchant));

  // Gross and tax arriving together, net already recorded.
  incoming.forEach((gross, grossIndex) => {
    if (!isInterestRow(gross.merchant) || minor(gross.amount) <= 0 || skip.has(grossIndex)) return;
    const taxIndex = incoming.findIndex((tax, index) => !skip.has(index) && isInterestTaxRow(tax.merchant) && days(tax.date, gross.date) < 1);
    if (taxIndex < 0) return;
    const net = minor(gross.amount) + minor(incoming[taxIndex]!.amount);
    const twin = existingInterest.find(({ row, index }) => !used.has(index) && minor(row.amount) === net && days(row.date, gross.date) <= WINDOW_DAYS);
    if (!twin) return;
    used.add(twin.index);
    skip.add(grossIndex).add(taxIndex);
  });

  // Net arriving, gross and tax already recorded.
  incoming.forEach((net, netIndex) => {
    if (!isInterestRow(net.merchant) || skip.has(netIndex)) return;
    for (const gross of existingInterest) {
      if (used.has(gross.index) || days(gross.row.date, net.date) > WINDOW_DAYS) continue;
      const tax = existingTax.find(({ row, index }) => !used.has(index) && days(row.date, gross.row.date) < 1 && minor(gross.row.amount) + minor(row.amount) === minor(net.amount));
      if (!tax) continue;
      used.add(gross.index).add(tax.index);
      skip.add(netIndex);
      return;
    }
  });

  return skip;
}
