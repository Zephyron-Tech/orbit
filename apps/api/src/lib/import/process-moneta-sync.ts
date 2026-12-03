import { createHash } from 'node:crypto';

import { prisma } from '@orbit-api/lib/db/prisma';
import { Prisma } from '@orbit-api/lib/generated/prisma/client';
import { buildIdempotencyKey } from '@orbit-api/lib/finance/idempotency';
import { createFxRateResolver, FxRateError } from '@orbit-api/lib/providers/fx/rate-lookup';
import type { ParsedTransaction } from '@orbit-api/lib/parsers/csv/types';

import { recordBalanceCheckpoint, type CheckpointResult } from './checkpoints';
import { autoCategorize } from './auto-categorize-sync';
import { buildOwnAccountIndex, isInternalTransfer, isBrokerFunding } from './internal-transfers';
import { matchPendingTransfers } from './transfer-sync';
import { resolveCategoryIds, resolveTransactionCategory } from './process-csv';
import { dropInterestTwins } from './drop-interest-twins';
import { findWindowMatch, indexCandidates } from './window-match';

/**
 * Writes transactions scraped live from Moneta's internet banking (the
 * mac-automation bot) straight into the ledger — no file, no CSV/XML/PDF
 * parsing. Every row already carries the bank's own real transaction
 * reference, so this always dedups via the EXTERNAL_ID strategy, the safest
 * case `buildIdempotencyKey` supports (unlike a credit-card PDF, which has
 * no reference at all).
 *
 * Deliberately reuses `resolveTransactionCategory`/`resolveCategoryIds`
 * (exported from `process-csv.ts` for exactly this) and the internal-transfer
 * heuristics, so a live-synced row is categorized and transfer-detected
 * identically to one that arrived via CSV — one implementation, not two that
 * could drift apart.
 */

/** The bare notice Moneta sends the moment a card is used, before the posting with the merchant. */
function isCardNotice(merchant: string | null): boolean {
  return merchant?.trim().toLowerCase() === 'platba kartou';
}

export class MonetaSyncError extends Error {
  constructor(
    message: string,
    readonly code: 'ACCOUNT_NOT_FOUND' | 'UNSUPPORTED_PROVIDER' | 'ALREADY_IMPORTED' | 'BAD_FORMAT',
  ) {
    super(message);
    this.name = 'MonetaSyncError';
  }
}

export interface MonetaSyncTransactionInput {
  /**
   * The bank's own reference. `null` for the email-fallback source (an Info
   * Servis notification carries no transaction id at all) — `buildIdempotencyKey`
   * already falls back to its ATTRIBUTES strategy whenever this is empty, so
   * no separate dedup path is needed here.
   */
  transactionId: string | null;
  date: string;
  amount: string;
  currency: string;
  merchant: string | null;
  description: string | null;
  counterAccount: string | null;
  sourceCategory: string | null;
  /** Free-text tag identifying which upstream channel produced this row (e.g. "moneta-sync-email-fallback"), kept in `rawData` only — never shown as the transaction's own description. */
  sourceTag?: string;
}

export interface ProcessMonetaSyncOptions {
  accountId: string;
  /** Current live balance, if the caller captured one — writes an AccountSnapshot checkpoint. */
  balance?: string | null;
  transactions: readonly MonetaSyncTransactionInput[];
  /** When true nothing is written; the caller gets the summary for confirmation. */
  dryRun?: boolean;
}

export interface MonetaSyncSummary {
  batchId: string | null;
  accountId: string;
  dryRun: boolean;
  rowCount: number;
  inserted: number;
  skipped: number;
  failed: number;
  failures: { transactionId: string | null; reason: string }[];
  checkpoint: CheckpointResult | null;
}

export async function processMonetaSyncTransactions(options: ProcessMonetaSyncOptions): Promise<MonetaSyncSummary> {
  const account = await prisma.account.findUnique({ where: { id: options.accountId } });

  if (!account) {
    throw new MonetaSyncError('Vybraný účet neexistuje', 'ACCOUNT_NOT_FOUND');
  }

  if (account.provider !== 'MONETA') {
    throw new MonetaSyncError(`Účet ${account.name} není u Monety`, 'UNSUPPORTED_PROVIDER');
  }

  // No real file exists for a live sync — the payload itself stands in for
  // one, so a byte-identical resend (a bot retry after a dropped response)
  // is still a safe no-op instead of a second batch.
  const fileHash = createHash('sha256')
    .update(JSON.stringify({ accountId: options.accountId, balance: options.balance ?? null, transactions: options.transactions }))
    .digest('hex');

  const previousBatch = await prisma.importBatch.findUnique({ where: { fileHash } });

  if (previousBatch?.status === 'COMPLETED') {
    // A completed batch only means "already imported" while its rows still
    // exist. A row can be deleted later (a wrong-sign resend, a manual
    // cleanup) without anyone deleting the ImportBatch with it — this batch
    // record would otherwise block a byte-identical resend forever, with
    // the caller told to treat it as success while nothing gets written.
    // Real incident: 11 of 31 resent moneta-sync rows in 2026-09 vanished
    // silently this way after only the Transaction rows (not their
    // ImportBatch) were deleted to fix an earlier wrong-sign import.
    const stillWritten = await prisma.transaction.count({ where: { importBatchId: previousBatch.id } });

    if (stillWritten > 0) {
      throw new MonetaSyncError(`Tento sync už byl zpracován ${previousBatch.createdAt.toISOString()}`, 'ALREADY_IMPORTED');
    }
  }

  // `ParsedTransaction.raw` is typed `Record<string, string>` because every
  // CSV/XML source row naturally is one; a scraped/email-parsed JSON row has
  // null fields too, so the real raw payload is kept separately
  // (`rawByIndex`, not by `transactionId` — every email-fallback row has the
  // same `null` id, so that would collide) instead of forcing it through
  // that narrower shape.
  const parsed: ParsedTransaction[] = options.transactions.map((row) => ({
    externalId: row.transactionId,
    date: new Date(`${row.date}T00:00:00.000Z`),
    amount: row.amount,
    currency: row.currency,
    merchant: row.merchant,
    description: row.description,
    counterAccount: row.counterAccount,
    sourceCategory: row.sourceCategory,
    raw: {},
  }));
  const rawByIndex = new Map(options.transactions.map((row, index) => [index, row]));

  const keyed = parsed.map((transaction, index) => ({
    transaction,
    index,
    key: buildIdempotencyKey({
      provider: 'MONETA',
      externalId: transaction.externalId,
      accountId: account.id,
      date: transaction.date,
      amount: transaction.amount,
      currency: transaction.currency,
      merchant: transaction.merchant,
    }),
  }));

  const existing = await prisma.transaction.findMany({
    where: { idempotencyKey: { in: keyed.map(({ key }) => key) } },
    select: { idempotencyKey: true },
  });
  const existingKeys = new Set(existing.map((row) => row.idempotencyKey));

  // A row with no bank reference (the e-mail fallback) is dated by when the
  // notification arrived, not by the bank's booking date. If a statement or
  // referenced row for the same payment is already in the ledger, a day or two
  // off, the exact key cannot see it and the payment would be counted twice.
  const hasReferenceLessRow = keyed.some(({ transaction }) => !transaction.externalId?.trim());
  const referencedIndex = hasReferenceLessRow
    ? indexCandidates(
        (
          await prisma.transaction.findMany({
            where: { accountId: account.id, externalId: { not: null } },
            select: { id: true, date: true, amount: true, currency: true },
          })
        ).map((row) => ({ id: row.id, date: row.date, amount: row.amount.toString(), currency: row.currency })),
      )
    : null;
  const claimedReferenced = new Set<string>();

  // A card payment or cash withdrawal arrives as two e-mails: "Platba kartou"
  // when the card is used, then the posting notice with the merchant a few
  // days later; the bank's own referenced row may follow too. Each later
  // record of the payment replaces the e-mail row in place (keeping its id, so
  // a pairing or category made meanwhile survives) instead of adding a second
  // row. A reference-less notice only replaces the bare "Platba kartou": two
  // equal purchases a day apart, both with merchants, are both real.
  const emailRows = await prisma.transaction.findMany({
    where: { accountId: account.id, source: 'API', externalId: null, settlementId: null, parentId: null },
    select: { id: true, date: true, amount: true, currency: true, merchant: true },
  });
  const toCandidate = (row: (typeof emailRows)[number]) => ({ id: row.id, date: row.date, amount: row.amount.toString(), currency: row.currency });
  const emailIndex = indexCandidates(emailRows.map(toCandidate));
  const cardNoticeIndex = indexCandidates(emailRows.filter((row) => isCardNotice(row.merchant)).map(toCandidate));
  const claimedEmail = new Set<string>();
  const superseding: { existingId: string; transaction: ParsedTransaction; index: number; key: string }[] = [];

  const seenInFile = new Set<string>();
  const fresh: { transaction: ParsedTransaction; index: number; key: string }[] = [];
  let skipped = 0;

  for (const entry of keyed) {
    const referencedTwin =
      referencedIndex && !entry.transaction.externalId?.trim()
        ? findWindowMatch(referencedIndex, entry.transaction, claimedReferenced)
        : null;

    if (referencedTwin) {
      claimedReferenced.add(referencedTwin);
    }

    if (existingKeys.has(entry.key) || seenInFile.has(entry.key) || referencedTwin) {
      skipped += 1;
      continue;
    }

    seenInFile.add(entry.key);

    const supersedes = isCardNotice(entry.transaction.merchant)
      ? null
      : findWindowMatch(entry.transaction.externalId?.trim() ? emailIndex : cardNoticeIndex, entry.transaction, claimedEmail);
    if (supersedes) {
      claimedEmail.add(supersedes);
      superseding.push({ existingId: supersedes, ...entry });
      continue;
    }

    fresh.push(entry);
  }

  // Month-end interest already recorded in the other shape (net vs gross and tax).
  skipped += await dropInterestTwins(account.id, fresh);

  const categoryIds = await resolveCategoryIds(parsed);
  const otherAccounts = await prisma.account.findMany({
    where: { id: { not: account.id } },
    select: { externalId: true, paymentAccount: true },
  });
  const ownAccountIndex = buildOwnAccountIndex(otherAccounts);

  const resolveFxRate = createFxRateResolver();
  const fxByKey = new Map<string, { amountCzk: Prisma.Decimal; fxRate: Prisma.Decimal }>();
  const fxFailures: { key: string; index: number; transaction: ParsedTransaction; reason: string }[] = [];

  await Promise.all(
    fresh
      .filter(({ transaction }) => transaction.currency !== 'CZK')
      .map(async ({ transaction, index, key }) => {
        try {
          const fxRate = await resolveFxRate(transaction.date, transaction.currency, 'CZK');
          fxByKey.set(key, { amountCzk: new Prisma.Decimal(transaction.amount).times(fxRate), fxRate });
        } catch (error: unknown) {
          const reason = error instanceof FxRateError ? error.message : 'FX rate lookup failed';
          fxFailures.push({ key, index, transaction, reason });
        }
      }),
  );

  if (options.dryRun) {
    return {
      batchId: null,
      accountId: account.id,
      dryRun: true,
      rowCount: parsed.length,
      inserted: fresh.length,
      skipped: skipped + superseding.length,
      failed: fxFailures.length,
      failures: fxFailures.map((failure) => ({ transactionId: failure.transaction.externalId, reason: failure.reason })),
      checkpoint: null,
    };
  }

  const batch = await prisma.$transaction(async (tx) => {
    const created = await tx.importBatch.upsert({
      where: { fileHash },
      update: { status: 'PENDING' },
      create: {
        provider: 'MONETA',
        accountId: account.id,
        filename: `moneta-live-sync-${account.id}-${new Date().toISOString()}.json`,
        fileHash,
        status: 'PENDING',
      },
    });

    if (fresh.length > 0) {
      await tx.transaction.createMany({
        skipDuplicates: true,
        data: fresh.map(({ transaction, index, key }) => {
          const internalTransfer =
            isInternalTransfer(transaction.counterAccount, ownAccountIndex) ||
            isBrokerFunding(transaction.merchant, transaction.description, transaction.amount);

          return {
            idempotencyKey: key,
            externalId: transaction.externalId,
            source: 'API' as const,
            kind: internalTransfer ? ('PENDING_TRANSFER' as const) : ('NORMAL' as const),
            importBatchId: created.id,
            accountId: account.id,
            categoryId: internalTransfer
              ? (categoryIds.get('transfer') ?? null)
              : (categoryIds.get(resolveTransactionCategory(transaction) ?? '') ?? null),
            date: transaction.date,
            amount: new Prisma.Decimal(transaction.amount),
            currency: transaction.currency,
            amountCzk: transaction.currency === 'CZK' ? new Prisma.Decimal(transaction.amount) : (fxByKey.get(key)?.amountCzk ?? null),
            fxRate: transaction.currency === 'CZK' ? null : (fxByKey.get(key)?.fxRate ?? null),
            merchant: transaction.merchant,
            description: transaction.description,
            rawData: rawByIndex.get(index) ?? {},
          };
        }),
      });
    }

    for (const { existingId, transaction, index, key } of superseding) {
      await tx.transaction.update({
        where: { id: existingId },
        data: {
          idempotencyKey: key,
          externalId: transaction.externalId,
          date: transaction.date,
          merchant: transaction.merchant,
          description: transaction.description,
          rawData: (rawByIndex.get(index) ?? {}) as Prisma.InputJsonObject,
        },
      });
      // The bare notice could not be categorized; the merchant now can be.
      const categoryId = categoryIds.get(resolveTransactionCategory(transaction) ?? '');
      if (categoryId) {
        await tx.transaction.updateMany({ where: { id: existingId, categoryId: null }, data: { categoryId } });
      }
    }

    if (fxFailures.length > 0) {
      await tx.ingestionEvent.createMany({
        data: fxFailures.map((failure) => ({
          provider: 'MONETA' as const,
          status: 'FAILED' as const,
          importBatchId: created.id,
          idempotencyKey: failure.key,
          rawPayload: rawByIndex.get(failure.index) ?? {},
          errorMessage: `Přepočet do CZK selhal: ${failure.reason}`,
        })),
      });
    }

    return tx.importBatch.update({
      where: { id: created.id },
      data: {
        status: 'COMPLETED',
        rowCount: parsed.length,
        insertedCount: fresh.length,
        skippedCount: skipped + superseding.length,
        failedCount: 0,
        completedAt: new Date(),
      },
    });
  });

  // Best-effort, as after a file import: a live row to one of our own
  // accounts pairs with its other leg, and a known merchant gets its category
  // straight away instead of waiting for the monthly statement.
  try {
    await matchPendingTransfers();
  } catch (error: unknown) {
    console.error('Transfer matching failed after live sync', error);
  }
  try {
    await autoCategorize({ importBatchId: batch.id });
  } catch (error: unknown) {
    console.error('Auto-categorization failed after live sync', error);
  }

  const checkpoint = options.balance
    ? await recordBalanceCheckpoint({
        accountId: account.id,
        day: new Date().toISOString().slice(0, 10),
        balance: options.balance,
        note: 'Moneta live sync',
        source: 'PROVIDER',
        importBatchId: batch.id,
      })
    : null;

  return {
    batchId: batch.id,
    accountId: account.id,
    dryRun: false,
    rowCount: parsed.length,
    inserted: fresh.length,
    skipped: skipped + superseding.length,
    failed: fxFailures.length,
    failures: fxFailures.map((failure) => ({ transactionId: failure.transaction.externalId, reason: failure.reason })),
    checkpoint,
  };
}
