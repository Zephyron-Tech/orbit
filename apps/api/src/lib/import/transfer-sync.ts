import { prisma } from '@orbit-api/lib/db/prisma';
import { findPassThroughPairs } from '@orbit-api/lib/finance/pass-through';
import { matchTransfers } from '@orbit-api/lib/finance/transfer-matching';

import {
  counterAccountFromRaw,
  resolveTransferTarget,
  type TransferTarget,
  type TransferTargetAccount,
  variableSymbolFromRaw,
} from './internal-transfers';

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
  /** Payments booked as one-sided transfers to an account without statements. */
  oneSided: number;
}

export async function matchPendingTransfers(): Promise<TransferSyncResult> {
  return prisma.$transaction(async (tx) => {
    // Matching is a read-then-write operation. One advisory lock prevents two
    // concurrent imports/manual runs from claiming the same legs twice.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(742022)`;

    await releaseOrphanLegs(tx);

    const accounts = await loadTargetAccounts(tx);
    const targetOf = (row: { accountId: string; rawData: unknown }): TransferTarget =>
      resolveTransferTarget(
        counterAccountFromRaw(row.rawData),
        variableSymbolFromRaw(row.rawData),
        accounts.filter((account) => account.id !== row.accountId),
      );
    await flagOwnAccountRows(tx, targetOf);
    await releaseMisroutedTransfers(tx, targetOf);

    const candidates = await tx.transaction.findMany({
      where: { kind: { in: ['INTERNAL_TRANSFER', 'PENDING_TRANSFER'] }, transferId: null, amountCzk: { not: null } },
      select: { id: true, accountId: true, date: true, amountCzk: true, currency: true, kind: true, rawData: true },
    });
    const anchored = candidates.flatMap((candidate) =>
      candidate.amountCzk
        ? [{
            id: candidate.id,
            accountId: candidate.accountId,
            date: candidate.date,
            amountCzk: candidate.amountCzk,
            currency: candidate.currency,
            allowedPartnerAccountIds: allowedPartners(targetOf(candidate)),
          }]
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
                  // A card purchase is never the other side of a transfer: money
                  // leaves a credit card only by being spent. Its payoff
                  // (positive) still qualifies. Without this a 1 000 Kč Portu
                  // deposit paired with 1 000 Kč of fuel three days later.
                  NOT: { account: { type: 'CREDIT' }, amountCzk: { lt: 0 } },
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

    await completeOneSidedTransfers(tx);
    const oneSided = await bookOneSidedTransfers(tx, accounts, targetOf);
    await pairPassThroughs(tx);
    await categorizeTransferRows(tx);

    return { matched: result.pairs.length, ambiguous: result.ambiguous.length, oneSided };
  });
}

type TransactionClient = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

interface SyncTargetAccount extends TransferTargetAccount {
  /** False for an account Orbit never imported a statement for. */
  hasStatements: boolean;
}

async function loadTargetAccounts(tx: TransactionClient): Promise<SyncTargetAccount[]> {
  const rows = await tx.account.findMany({
    select: { id: true, externalId: true, paymentAccount: true, paymentReferences: true, _count: { select: { importBatches: true } } },
  });
  return rows.map(({ _count, ...account }) => ({ ...account, hasStatements: _count.importBatches > 0 }));
}

function allowedPartners(target: TransferTarget): ReadonlySet<string> | undefined {
  if (target.status === 'resolved') return new Set([target.accountId]);
  if (target.status === 'unresolved') return new Set(target.accountIds);
  return undefined;
}

/**
 * Undoes a transfer whose payment now points elsewhere: a Variabilní symbol
 * was added or changed, or a second account came to share the collection
 * account. Its legs go back to waiting and are matched again below, so
 * history follows the accounts' current symbols without a separate backfill.
 */
async function releaseMisroutedTransfers(tx: TransactionClient, targetOf: (row: { accountId: string; rawData: unknown }) => TransferTarget): Promise<void> {
  const rows = await tx.transaction.findMany({
    where: { kind: { in: ['INTERNAL_TRANSFER', 'PENDING_TRANSFER'] }, transferId: { not: null } },
    select: {
      id: true,
      accountId: true,
      rawData: true,
      transferId: true,
      transfer: { select: { counterpartAccountId: true, legs: { select: { id: true, accountId: true } } } },
    },
  });

  const misrouted = rows.filter((row) => {
    const allowed = allowedPartners(targetOf(row));
    if (!allowed || !row.transfer) return false;
    const partners = row.transfer.counterpartAccountId
      ? [row.transfer.counterpartAccountId]
      : row.transfer.legs.filter((leg) => leg.id !== row.id).map((leg) => leg.accountId);
    return partners.some((accountId) => !allowed.has(accountId));
  });
  if (misrouted.length === 0) return;

  const transferIds = [...new Set(misrouted.flatMap((row) => (row.transferId ? [row.transferId] : [])))];
  await tx.transaction.updateMany({ where: { transferId: { in: transferIds } }, data: { transferId: null, kind: 'PENDING_TRANSFER' } });
  await tx.transfer.deleteMany({ where: { id: { in: transferIds } } });
}

/**
 * A payment to an account that has no statements in Orbit (a pension fund,
 * building savings, a Portu portfolio tracked by hand) never gets a second
 * leg to pair with. When its counterparty account and symbol name exactly one
 * such account, it is booked as a one-sided transfer to it: a transfer, not
 * spending, and not left in the Action centre. An unresolved one stays there.
 */
async function bookOneSidedTransfers(
  tx: TransactionClient,
  accounts: readonly SyncTargetAccount[],
  targetOf: (row: { accountId: string; rawData: unknown }) => TransferTarget,
): Promise<number> {
  const withoutStatements = new Set(accounts.filter((account) => !account.hasStatements).map((account) => account.id));
  if (withoutStatements.size === 0) return 0;

  const rows = await tx.transaction.findMany({
    where: { kind: { in: ['INTERNAL_TRANSFER', 'PENDING_TRANSFER'] }, transferId: null, transferDismissedAt: null },
    select: { id: true, accountId: true, rawData: true },
  });

  let booked = 0;
  for (const row of rows) {
    const target = targetOf(row);
    if (target.status !== 'resolved' || !withoutStatements.has(target.accountId)) continue;
    await tx.transfer.create({ data: { counterpartAccountId: target.accountId, legs: { connect: [{ id: row.id }] } } });
    await tx.transaction.update({ where: { id: row.id }, data: { kind: 'INTERNAL_TRANSFER' } });
    booked += 1;
  }
  return booked;
}

/**
 * A Transfer with one leg left (its partner was deleted, e.g. as a duplicate)
 * would keep the survivor out of matching forever: only `transferId: null`
 * rows are candidates. Free the survivor so it can pair again.
 */
async function releaseOrphanLegs(tx: TransactionClient): Promise<void> {
  // A one-sided transfer (`counterpartAccountId`) is complete with one leg.
  const orphans = await tx.$queryRaw<{ transferId: string }[]>`
    SELECT t."transferId" FROM "Transaction" t JOIN "Transfer" tr ON tr.id = t."transferId"
    WHERE tr."counterpartAccountId" IS NULL
    GROUP BY t."transferId" HAVING COUNT(*) < 2`;
  if (orphans.length === 0) return;
  const ids = orphans.map((row) => row.transferId);
  await tx.transaction.updateMany({ where: { transferId: { in: ids } }, data: { transferId: null } });
  await tx.transfer.deleteMany({ where: { id: { in: ids } } });
}

/**
 * Import flags a transfer only when the counterparty account is already known
 * at that moment. A row imported before the other account got its number or
 * symbol, or from a source that sent them in a field the importer did not
 * read (the e-mail fallback keeps the symbol only in its text), stays an
 * ordinary expense or income. Re-check every such row against the accounts
 * Orbit knows now. Settled and shared rows are agreements between people and
 * are never touched.
 */
async function flagOwnAccountRows(tx: TransactionClient, targetOf: (row: { accountId: string; rawData: unknown }) => TransferTarget): Promise<void> {
  const rows = await tx.transaction.findMany({
    where: { kind: 'NORMAL', transferId: null, settlementId: null, isShared: false },
    select: { id: true, accountId: true, rawData: true },
  });
  const flagged = rows.filter((row) => targetOf(row).status !== 'none').map((row) => row.id);
  if (flagged.length === 0) return;

  const transferCategory = await tx.category.findUnique({ where: { key: 'transfer' }, select: { id: true } });
  await tx.transaction.updateMany({ where: { id: { in: flagged } }, data: { kind: 'PENDING_TRANSFER' } });
  if (transferCategory) {
    await tx.transaction.updateMany({ where: { id: { in: flagged }, categoryId: null }, data: { categoryId: transferCategory.id } });
  }
}

/**
 * A one-sided transfer gets its second leg once the other account's own
 * record of it arrives: a card payoff confirmed by its symbol, then the card
 * statement with "PŘIJATÁ SPLÁTKA"; a payment to a hand-kept account that
 * later starts importing statements. Without this the arriving row would
 * count as income. Only one row of the opposite amount, a few days on, may
 * claim it; two would be a guess.
 */
async function completeOneSidedTransfers(tx: TransactionClient): Promise<void> {
  const oneSided = await tx.transfer.findMany({
    where: { counterpartAccountId: { not: null } },
    select: { id: true, counterpartAccountId: true, legs: { select: { id: true, date: true, amountCzk: true } } },
  });
  const claimed = new Set<string>();

  for (const transfer of oneSided) {
    const leg = transfer.legs[0];
    if (transfer.legs.length !== 1 || !leg?.amountCzk || !transfer.counterpartAccountId) continue;
    const day = 24 * 60 * 60 * 1000;
    const twins = await tx.transaction.findMany({
      where: {
        accountId: transfer.counterpartAccountId,
        transferId: null,
        transferDismissedAt: null,
        settlementId: null,
        isShared: false,
        kind: { in: ['NORMAL', 'PENDING_TRANSFER', 'INTERNAL_TRANSFER'] },
        amountCzk: leg.amountCzk.negated(),
        date: { gte: new Date(leg.date.getTime() - 2 * day), lte: new Date(leg.date.getTime() + 5 * day) },
      },
      select: { id: true },
    });
    const twin = twins.filter((row) => !claimed.has(row.id));
    if (twin.length !== 1 || !twin[0]) continue;
    claimed.add(twin[0].id);

    await tx.transfer.update({ where: { id: transfer.id }, data: { counterpartAccountId: null, legs: { connect: [{ id: twin[0].id }] } } });
    await tx.transaction.update({ where: { id: twin[0].id }, data: { kind: 'INTERNAL_TRANSFER' } });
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
