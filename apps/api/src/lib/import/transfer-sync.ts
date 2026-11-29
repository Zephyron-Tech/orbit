import { prisma } from '@orbit-api/lib/db/prisma';
import { findPassThroughPairs } from '@orbit-api/lib/finance/pass-through';
import { matchTransfers } from '@orbit-api/lib/finance/transfer-matching';

import { buildOwnAccountIndex, counterAccountFromRaw, isInternalTransfer } from './internal-transfers';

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

    await releaseOrphanLegs(tx);
    await flagOwnAccountRows(tx);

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

    await pairPassThroughs(tx);
    await categorizeTransferRows(tx);

    return { matched: result.pairs.length, ambiguous: result.ambiguous.length };
  });
}

type TransactionClient = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * A Transfer with one leg left (its partner was deleted, e.g. as a duplicate)
 * would keep the survivor out of matching forever: only `transferId: null`
 * rows are candidates. Free the survivor so it can pair again.
 */
async function releaseOrphanLegs(tx: TransactionClient): Promise<void> {
  const orphans = await tx.$queryRaw<{ transferId: string }[]>`
    SELECT "transferId" FROM "Transaction" WHERE "transferId" IS NOT NULL GROUP BY "transferId" HAVING COUNT(*) < 2`;
  if (orphans.length === 0) return;
  const ids = orphans.map((row) => row.transferId);
  await tx.transaction.updateMany({ where: { transferId: { in: ids } }, data: { transferId: null } });
  await tx.transfer.deleteMany({ where: { id: { in: ids } } });
}

/**
 * Import flags a transfer only when the counterparty account is already known
 * at that moment. A row imported before the other account got its number, or
 * from a source that sent the number in a field the importer did not read,
 * stays an ordinary expense or income. Re-check every such row against the
 * accounts Orbit knows now. Settled and shared rows are agreements between
 * people and are never touched.
 */
async function flagOwnAccountRows(tx: TransactionClient): Promise<void> {
  const accounts = await tx.account.findMany({ select: { id: true, externalId: true } });
  const indexByAccount = new Map(
    accounts.map((account) => [account.id, buildOwnAccountIndex(accounts.filter((other) => other.id !== account.id))]),
  );
  const rows = await tx.transaction.findMany({
    where: { kind: 'NORMAL', transferId: null, settlementId: null, isShared: false },
    select: { id: true, accountId: true, rawData: true },
  });
  const flagged = rows
    .filter((row) => {
      const own = indexByAccount.get(row.accountId);
      return own !== undefined && isInternalTransfer(counterAccountFromRaw(row.rawData), own);
    })
    .map((row) => row.id);
  if (flagged.length === 0) return;

  const transferCategory = await tx.category.findUnique({ where: { key: 'transfer' }, select: { id: true } });
  await tx.transaction.updateMany({ where: { id: { in: flagged } }, data: { kind: 'PENDING_TRANSFER' } });
  if (transferCategory) {
    await tx.transaction.updateMany({ where: { id: { in: flagged }, categoryId: null }, data: { categoryId: transferCategory.id } });
  }
}

/**
 * Links money that only passed through (see `lib/finance/pass-through.ts`).
 * A row a person already un-paired carries `transferDismissedAt` and is never
 * offered again.
 */
async function pairPassThroughs(tx: TransactionClient): Promise<void> {
  const rows = await tx.transaction.findMany({
    where: { kind: 'NORMAL', transferId: null, transferDismissedAt: null, settlementId: null, parentId: null, isShared: false, amountCzk: { not: null } },
    select: { id: true, accountId: true, date: true, amountCzk: true, merchant: true, description: true },
  });
  const pairs = findPassThroughPairs(rows.flatMap((row) => (row.amountCzk ? [{ ...row, amountCzk: row.amountCzk }] : [])));
  if (pairs.length === 0) return;

  for (const [inId, outId] of pairs) {
    await tx.transfer.create({ data: { legs: { connect: [{ id: inId }, { id: outId }] } } });
  }
  await tx.transaction.updateMany({ where: { id: { in: pairs.flat() }, kind: 'NORMAL' }, data: { kind: 'PASS_THROUGH' } });
}

/** A transfer is a transfer: it should not sit among "Bez kategorie" waiting for a person. */
async function categorizeTransferRows(tx: TransactionClient): Promise<void> {
  const transferCategory = await tx.category.findUnique({ where: { key: 'transfer' }, select: { id: true } });
  if (!transferCategory) return;
  await tx.transaction.updateMany({
    where: { kind: { in: ['INTERNAL_TRANSFER', 'PENDING_TRANSFER', 'PASS_THROUGH'] }, categoryId: null },
    data: { categoryId: transferCategory.id },
  });
}
