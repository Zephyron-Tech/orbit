import type { Prisma } from '@orbit-api/lib/generated/prisma/client';

import { normalizeMerchant } from './idempotency';

/**
 * Finds money that only passed through: two ordinary rows that cancel out
 * and plainly belong together, so neither is real income or spending.
 *
 * - Round trip with one counterparty: the same named payee on both sides,
 *   opposite signs, amounts within 2 % in CZK (a CZK payment answered in EUR
 *   still pairs), at most `WINDOW_DAYS` apart. Covers a currency swap with a
 *   partner and a purchase refunded in full.
 * - Withdrawal on request: an incoming payment whose message asks for cash
 *   ("vybrat") and an outgoing row of the exact amount on the same account.
 *
 * Each row pairs at most once, with its nearest candidate. Two candidates
 * equally near mean Orbit would be guessing, so the row is left alone.
 */

export const WINDOW_DAYS = 3;
const TOLERANCE = 0.02;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Bank labels shared by unrelated payments; they say nothing about the payee. */
const GENERIC = /^(OKAMZITA UHRADA|PLATBA KARTOU|TRVALY PRIK K UHRADE|PRIKAZ K UHRADE|DOMACI PRIKAZ|PREVOD|VKLAD ATM)/;
const WITHDRAW_REQUEST = /\bVYBRAT\b/;

export interface PassThroughCandidate {
  id: string;
  accountId: string;
  date: Date;
  amountCzk: Prisma.Decimal;
  merchant: string | null;
  description: string | null;
}

function payeeKey(row: PassThroughCandidate): string {
  const key = normalizeMerchant(row.merchant);
  return key && !GENERIC.test(key) ? key : '';
}

function asksForWithdrawal(row: PassThroughCandidate): boolean {
  return row.amountCzk.greaterThan(0) && WITHDRAW_REQUEST.test(normalizeMerchant(`${row.merchant ?? ''} ${row.description ?? ''}`));
}

function within(a: PassThroughCandidate, b: PassThroughCandidate): number | null {
  const gap = Math.abs(a.date.getTime() - b.date.getTime());
  return gap <= WINDOW_DAYS * DAY_MS ? gap : null;
}

function cancels(incoming: PassThroughCandidate, outgoing: PassThroughCandidate, tolerance: number): boolean {
  const target = incoming.amountCzk.abs();
  return target.greaterThan(0) && outgoing.amountCzk.abs().minus(target).abs().lessThanOrEqualTo(target.times(tolerance));
}

function matches(incoming: PassThroughCandidate, outgoing: PassThroughCandidate): boolean {
  if (asksForWithdrawal(incoming) && incoming.accountId === outgoing.accountId && cancels(incoming, outgoing, 0)) return true;
  const key = payeeKey(incoming);
  return key !== '' && key === payeeKey(outgoing) && cancels(incoming, outgoing, TOLERANCE);
}

/** [incomingId, outgoingId] pairs. */
export function findPassThroughPairs(rows: readonly PassThroughCandidate[]): [string, string][] {
  const incoming = rows.filter((row) => row.amountCzk.greaterThan(0)).sort((a, b) => a.date.getTime() - b.date.getTime());
  const outgoing = rows.filter((row) => row.amountCzk.lessThan(0));
  const claimed = new Set<string>();
  const pairs: [string, string][] = [];

  for (const inRow of incoming) {
    const options = outgoing
      .filter((outRow) => !claimed.has(outRow.id) && matches(inRow, outRow))
      .flatMap((outRow) => {
        const gap = within(inRow, outRow);
        return gap === null ? [] : [{ outRow, gap }];
      })
      .sort((a, b) => a.gap - b.gap);
    const [best, runnerUp] = options;
    if (!best || (runnerUp && runnerUp.gap === best.gap)) continue;
    claimed.add(best.outRow.id);
    pairs.push([inRow.id, best.outRow.id]);
  }

  return pairs;
}
