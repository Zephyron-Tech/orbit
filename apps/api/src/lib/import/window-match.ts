import { toBookingDay, toMinorUnits } from '@orbit-api/lib/finance/idempotency';

/**
 * Matching of the same real transaction recorded twice by two channels.
 *
 * A live-sync row built from an Info Servis e-mail carries no bank reference,
 * and its date is the day the notification arrived. The statement or CSV row
 * for the same payment carries the bank's own booking date, which is often one
 * or two days later. The exact-day signature therefore misses it and the
 * payment lands in the ledger twice, inflating every balance derived from the
 * ledger. This module matches within a small date window instead.
 */

/**
 * Largest gap, in days, between notification date and bank booking date. A
 * card payment can settle several days later over a weekend: gaps of four and
 * five days were seen on real data.
 */
export const RECONCILE_WINDOW_DAYS = 5;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface WindowCandidate {
  id: string;
  date: Date;
  amount: string;
  currency: string;
}

export function buildAmountKey(amount: string, currency: string): string {
  return `${toMinorUnits(amount)}|${currency.trim().toUpperCase()}`;
}

function dayNumber(date: Date): number {
  return Math.round(Date.parse(`${toBookingDay(date)}T00:00:00.000Z`) / DAY_MS);
}

export function indexCandidates(candidates: readonly WindowCandidate[]): Map<string, WindowCandidate[]> {
  const byAmount = new Map<string, WindowCandidate[]>();

  for (const candidate of candidates) {
    const key = buildAmountKey(candidate.amount, candidate.currency);
    byAmount.set(key, [...(byAmount.get(key) ?? []), candidate]);
  }

  return byAmount;
}

/**
 * Picks the unclaimed candidate with the same amount and currency closest in
 * date, within `RECONCILE_WINDOW_DAYS`.
 *
 * Candidates tied on distance are interchangeable only when they share a
 * booking day (same amount, same day: nothing distinguishes them), so the
 * first is taken. A tie across two different days is a genuine ambiguity and
 * returns null: guessing wrong would silently re-identify the wrong row.
 */
export function findWindowMatch(
  byAmount: ReadonlyMap<string, readonly WindowCandidate[]>,
  row: { date: Date; amount: string; currency: string },
  claimed: ReadonlySet<string>,
): string | null {
  const rowDay = dayNumber(row.date);
  const near = (byAmount.get(buildAmountKey(row.amount, row.currency)) ?? [])
    .filter((candidate) => !claimed.has(candidate.id))
    .map((candidate) => ({ candidate, distance: Math.abs(dayNumber(candidate.date) - rowDay) }))
    .filter(({ distance }) => distance <= RECONCILE_WINDOW_DAYS);

  if (near.length === 0) {
    return null;
  }

  const best = Math.min(...near.map(({ distance }) => distance));
  const closest = near.filter(({ distance }) => distance === best);
  const days = new Set(closest.map(({ candidate }) => dayNumber(candidate.date)));

  if (days.size > 1) {
    return null;
  }

  return closest[0]?.candidate.id ?? null;
}
