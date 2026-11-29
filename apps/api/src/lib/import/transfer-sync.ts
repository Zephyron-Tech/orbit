import { prisma } from '@orbit-api/lib/db/prisma';
import { matchTransfers } from '@orbit-api/lib/finance/transfer-matching';

/**
 * Database-facing wrapper around the pure matcher in
 * `lib/finance/transfer-matching.ts`. Only rows still unmatched are ever
 * considered, so calling this repeatedly (after every import, after a manual
 * re-classification, or from a button) is always safe — it can only add new
 * pairs, never touch an existing one.
 */
export interface TransferSyncResult {
  matched: number;
  ambiguous: number;
}

export async function matchPendingTransfers(): Promise<TransferSyncResult> {
  return prisma.$transaction(async (tx) => {
    // Matching is a read-then-write operation. One advisory lock prevents two
    // concurrent imports/manual runs from claiming the same legs twice.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(742022)`;

    const candidates = await tx.transaction.findMany({
      where: { kind: { in: ['INTERNAL_TRANSFER', 'PENDING_TRANSFER'] }, transferId: null, amountCzk: { not: null } },
      select: { id: true, accountId: true, date: true, amountCzk: true, currency: true, kind: true },
    });
    const anchored = candidates.flatMap((candidate) =>
      candidate.amountCzk
        ? [{ id: candidate.id, accountId: candidate.accountId, date: candidate.date, amountCzk: candidate.amountCzk, currency: candidate.currency }]
        : [],
    );

    // The other leg of a flagged transfer is often an ordinary row: a live-sync
    // row has no counterparty account, so nothing ever flagged it. Offer such
    // rows as partners. Only ones that could plausibly pair (a similar amount
    // of opposite sign, a few days apart) are read, and a settled or shared
    // row is never touched — both are read-only agreements between people.
    const partnerWindowMs = 4 * 24 * 60 * 60 * 1000;
    const partnerRows =
      anchored.length === 0
        ? []
        : await tx.transaction.findMany({
            where: {
              kind: 'NORMAL',
              transferId: null,
              settlementId: null,
              isShared: false,
              amountCzk: { not: null },
              OR: anchored.map((leg) => {
                const target = leg.amountCzk.negated();
                const slack = target.abs().times(0.021);

                return {
                  date: { gte: new Date(leg.date.getTime() - partnerWindowMs), lte: new Date(leg.date.getTime() + partnerWindowMs) },
                  amountCzk: { gte: target.minus(slack), lte: target.plus(slack) },
                  accountId: { not: leg.accountId },
                };
              }),
            },
            select: { id: true, accountId: true, date: true, amountCzk: true, currency: true },
          });
    const partners = partnerRows.flatMap((row) =>
      row.amountCzk
        ? [{ id: row.id, accountId: row.accountId, date: row.date, amountCzk: row.amountCzk, currency: row.currency, anchored: false }]
        : [],
    );

    const result = matchTransfers([...anchored, ...partners]);

    await Promise.all(result.pairs.map(async ([outId, inId]) => {
      await tx.transfer.create({ data: { legs: { connect: [{ id: outId }, { id: inId }] } } });
      await tx.transaction.updateMany({
        where: { id: { in: [outId, inId] }, kind: { in: ['PENDING_TRANSFER', 'NORMAL'] } },
        data: { kind: 'INTERNAL_TRANSFER' },
      });
    }));

    return { matched: result.pairs.length, ambiguous: result.ambiguous.length };
  });
}
