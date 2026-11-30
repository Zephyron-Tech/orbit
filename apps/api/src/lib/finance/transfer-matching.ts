import { Prisma } from '@orbit-api/lib/generated/prisma/client';

/**
 * Pairs up the two legs of a transfer between our own accounts. Pure:
 * candidates in, a verdict out. No Prisma, no id generation.
 *
 * `kind: INTERNAL_TRANSFER` alone (set at import time by matching the
 * counterparty account number, see `lib/import/internal-transfers.ts`) is only
 * a one-sided guess — it never confirms the other leg exists or that the
 * amounts actually cancel. A false positive there would silently vanish from
 * settlement as "just a transfer". Matching is the proof.
 *
 * Only an amount match within a short date window counts. When more than one
 * candidate on the other side has a matching amount in the window, none of
 * that group is matched — guessing wrong is worse than asking a human, the
 * same rule the CSV parser and the balance checkpoint already follow.
 *
 * Same-currency legs must match **exactly** — a bank moves the exact amount
 * between two of your own accounts, no reason to ever tolerate a gap there.
 * Cross-currency legs get a small tolerance: the CZK leg carries the bank's
 * own real applied conversion, but a foreign-currency leg's `amountCzk` is
 * computed from an ECB reference rate (`lib/providers/fx/rate-lookup.ts`),
 * which never exactly equals the bank's actual spread.
 */

export interface TransferCandidate {
  id: string;
  accountId: string;
  date: Date;
  amountCzk: Prisma.Decimal;
  currency: string;
  /**
   * True (the default) when this row was already flagged as a transfer, by its
   * counterparty account or a broker payee. False for an ordinary `NORMAL` row
   * that is only offered as a possible other leg: a live-sync row for the same
   * transfer often carries no counterparty account, so it was never flagged,
   * and without this its already-flagged twin stayed unmatched forever.
   *
   * A pair needs at least one anchored leg. Two unanchored rows never pair:
   * the same amount on two accounts is, on its own, no evidence of anything.
   */
  anchored?: boolean;
  /**
   * The accounts this leg may pair with, when its counterparty account and
   * Variabilní symbol narrowed that down (see `resolveTransferTarget`).
   * A payment to a shared Portu collection account must not pair with a
   * deposit into the other portfolio just because the amounts agree.
   */
  allowedPartnerAccountIds?: ReadonlySet<string>;
}

/**
 * 2% — real cross-currency transfers observed live showed 0.02%-0.18% gaps
 * between the bank's applied rate and the ECB reference rate. Generous
 * headroom without inviting a false match: same-currency pairs never use
 * this at all, and the ambiguity check below still abstains whenever the
 * tolerance lets in more than one candidate.
 */
const FX_SPREAD_TOLERANCE = 0.02;

const isAnchored = (candidate: TransferCandidate): boolean => candidate.anchored !== false;

const accepts = (leg: TransferCandidate, partner: TransferCandidate): boolean =>
  leg.allowedPartnerAccountIds === undefined || leg.allowedPartnerAccountIds.has(partner.accountId);

const mayPair = (a: TransferCandidate, b: TransferCandidate): boolean => accepts(a, b) && accepts(b, a);

/**
 * Narrows a multi-way match when it involves unanchored rows: the one nearest
 * in date wins if it is unique. Rows that were already anchored keep the strict
 * rule (any multi-way match is ambiguous), because there the evidence is equal.
 */
function narrowByNearestDate(origin: TransferCandidate, matches: TransferCandidate[]): TransferCandidate[] {
  if (matches.length < 2 || matches.every(isAnchored)) {
    return matches;
  }

  const distance = (candidate: TransferCandidate): number => Math.abs(candidate.date.getTime() - origin.date.getTime());
  const best = Math.min(...matches.map(distance));
  const nearest = matches.filter((candidate) => distance(candidate) === best);

  return nearest.length === 1 ? nearest : matches;
}

function amountsMatch(a: TransferCandidate, b: TransferCandidate, target: Prisma.Decimal): boolean {
  if (a.currency === b.currency) {
    return b.amountCzk.equals(target);
  }

  const diff = b.amountCzk.minus(target).abs();
  const tolerance = Prisma.Decimal.max(a.amountCzk.abs(), b.amountCzk.abs()).times(FX_SPREAD_TOLERANCE);

  return diff.lessThanOrEqualTo(tolerance);
}

export interface MatchResult {
  /** [outgoingId, incomingId] pairs, ready to be written as a Transfer. */
  pairs: [string, string][];
  /** Candidate ids that could not be safely matched, one way or the other. */
  ambiguous: string[];
}

const DEFAULT_WINDOW_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

export function matchTransfers(
  candidates: readonly TransferCandidate[],
  windowDays = DEFAULT_WINDOW_DAYS,
): MatchResult {
  const pairs: [string, string][] = [];
  const ambiguousSet = new Set<string>();
  const consumed = new Set<string>();

  // Deterministic order: date, then id. Nothing here should depend on the
  // order candidates were passed in.
  const sorted = [...candidates].sort((a, b) => {
    const byDate = a.date.getTime() - b.date.getTime();

    return byDate !== 0 ? byDate : a.id.localeCompare(b.id);
  });

  for (const outgoing of sorted) {
    if (consumed.has(outgoing.id) || ambiguousSet.has(outgoing.id)) {
      continue;
    }

    if (!outgoing.amountCzk.isNegative()) {
      continue;
    }

    const target = outgoing.amountCzk.negated();
    const windowMs = windowDays * DAY_MS;

    const rawMatches = sorted.filter(
      (candidate) =>
        candidate.id !== outgoing.id &&
        (isAnchored(outgoing) || isAnchored(candidate)) &&
        !consumed.has(candidate.id) &&
        candidate.accountId !== outgoing.accountId &&
        mayPair(outgoing, candidate) &&
        amountsMatch(outgoing, candidate, target) &&
        Math.abs(candidate.date.getTime() - outgoing.date.getTime()) <= windowMs,
    );

    const matches = narrowByNearestDate(outgoing, rawMatches);

    if (matches.length === 0) {
      continue;
    }

    if (matches.length > 1) {
      ambiguousSet.add(outgoing.id);
      for (const match of matches) {
        ambiguousSet.add(match.id);
      }
      continue;
    }

    const incoming = matches[0];

    if (!incoming) {
      continue;
    }

    // The other side might itself have more than one candidate pointing back
    // at it (e.g. two -X legs both within the window of one +X leg). Check
    // symmetrically before committing — from incoming's perspective, a
    // matching leg is negative, not positive like `target`.
    const reverseTarget = incoming.amountCzk.negated();
    const rawReverseMatches = sorted.filter(
      (candidate) =>
        candidate.id !== incoming.id &&
        (isAnchored(incoming) || isAnchored(candidate)) &&
        !consumed.has(candidate.id) &&
        candidate.accountId !== incoming.accountId &&
        mayPair(incoming, candidate) &&
        amountsMatch(incoming, candidate, reverseTarget) &&
        Math.abs(candidate.date.getTime() - incoming.date.getTime()) <= windowMs,
    );

    const reverseMatches = narrowByNearestDate(incoming, rawReverseMatches);

    if (reverseMatches.length > 1) {
      ambiguousSet.add(outgoing.id);
      ambiguousSet.add(incoming.id);
      for (const match of reverseMatches) {
        ambiguousSet.add(match.id);
      }
      continue;
    }

    // From the incoming side a nearer row may win; then this outgoing loses to
    // it and is left for its own turn rather than stealing the incoming leg.
    if (reverseMatches[0] && reverseMatches[0].id !== outgoing.id) {
      continue;
    }

    pairs.push([outgoing.id, incoming.id]);
    consumed.add(outgoing.id);
    consumed.add(incoming.id);
  }

  return {
    pairs,
    ambiguous: [...ambiguousSet].filter((id) => !consumed.has(id)),
  };
}
