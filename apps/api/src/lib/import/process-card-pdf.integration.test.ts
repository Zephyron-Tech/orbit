/**
 * Integration test: a credit-card PDF statement arriving after the same month
 * was already imported from the card's CSV export. Requires a running database.
 *
 * The PDF has no per-row reference and dates a payment by when it was posted,
 * a day or more after the CSV's "Datum uskutečnění". Without a window match the
 * whole month was inserted a second time.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '@orbit-api/lib/db/prisma';
import { processCsvImport } from '@orbit-api/lib/import/process-csv';

const STATEMENT_TEXT = readFileSync(join(process.cwd(), 'docs/samples/moneta/credit-card-2026-08.txt'), 'utf8');
let statementText = STATEMENT_TEXT;

// The fixture is the statement's extracted text; stand in for the PDF reader.
vi.mock('pdf-parse', () => ({
  PDFParse: class {
    static setWorker(): void {}
    getText(): Promise<{ text: string }> {
      return Promise.resolve({ text: statementText });
    }
    destroy(): Promise<void> {
      return Promise.resolve();
    }
  },
}));

let accountId = '';

beforeEach(async () => {
  const account = await prisma.account.create({
    data: { name: 'Card PDF test', type: 'CREDIT', provider: 'MONETA', externalId: '1010774842', cardLast4: '1234' },
  });
  accountId = account.id;
});

afterEach(async () => {
  statementText = STATEMENT_TEXT;
  await prisma.transaction.deleteMany({ where: { accountId } });
  await prisma.accountSnapshot.deleteMany({ where: { accountId } });
  await prisma.importBatch.deleteMany({ where: { accountId } });
  await prisma.account.delete({ where: { id: accountId } });
});

/** A row the card's CSV export wrote: it carries a reference and the purchase date. */
function csvRow(reference: string, date: string, amount: string, merchant: string) {
  return {
    accountId,
    source: 'CSV_IMPORT' as const,
    kind: 'NORMAL' as const,
    idempotencyKey: `card-pdf-test-${reference}`,
    externalId: reference,
    date: new Date(`${date}T00:00:00.000Z`),
    amount,
    currency: 'CZK',
    amountCzk: amount,
    merchant,
    rawData: {},
  };
}

const PDF_BYTES = new TextEncoder().encode('%PDF-1.7 stand-in');

describe('card PDF after the card CSV', () => {
  it('skips the rows the CSV already recorded a day or two earlier', async () => {
    await prisma.transaction.createMany({
      data: [
        csvRow('ref-kaufland', '2026-08-20', '-128.50', 'KAUFLAND CZ 1510 PLZEN BORY CZ'),
        csvRow('ref-alza', '2026-08-22', '-379.00', 'Alza.cz a.s. Prague CZ'),
      ],
    });

    const summary = await processCsvImport({ bytes: PDF_BYTES, filename: 'SCC_1010774842_20260831.pdf', accountId, dryRun: false });

    expect(summary.skipped).toBe(2);
    expect(summary.inserted).toBe(13);
    expect(await prisma.transaction.count({ where: { accountId, amount: '-128.50' } })).toBe(1);
  });

  it('prefers the same merchant when two equal amounts are a day away either side', async () => {
    await prisma.transaction.createMany({
      data: [
        csvRow('ref-globdata', '2026-08-27', '-10.00', 'GLOBDAT*GLOBDATA a.s.  Praha 1'),
        csvRow('ref-parking', '2026-08-29', '-10.00', 'parkovani Plzen'),
      ],
    });

    const summary = await processCsvImport({ bytes: PDF_BYTES, filename: 'SCC_1010774842_20260831.pdf', accountId, dryRun: false });

    expect(summary.skipped).toBe(1);
    expect(await prisma.transaction.count({ where: { accountId, amount: '-10.00' } })).toBe(2);
  });

  it('still inserts every row when no other channel recorded the month', async () => {
    const summary = await processCsvImport({ bytes: PDF_BYTES, filename: 'SCC_1010774842_20260831.pdf', accountId, dryRun: false });

    expect(summary.inserted).toBe(15);
    expect(summary.skipped).toBe(0);
  });

  it('keeps two identical purchases on the same day as two rows', async () => {
    const row = '20.08.2026\n19.08.2026\nKAUFLAND CZ 1510 PLZEN BORY CZ - 128,50\n';
    expect(statementText).toContain(row);
    statementText = statementText.replace(row, row + row);

    const summary = await processCsvImport({ bytes: PDF_BYTES, filename: 'SCC_1010774842_20260831.pdf', accountId, dryRun: false });

    expect(summary.inserted).toBe(16);
    expect(await prisma.transaction.count({ where: { accountId, amount: '-128.50' } })).toBe(2);
  });

  it('adds only the second of two identical purchases when the first is already recorded', async () => {
    const row = '20.08.2026\n19.08.2026\nKAUFLAND CZ 1510 PLZEN BORY CZ - 128,50\n';
    statementText = statementText.replace(row, row + row);
    await prisma.transaction.create({
      data: { ...csvRow('unused', '2026-08-20', '-128.50', 'KAUFLAND CZ 1510 PLZEN BORY CZ'), idempotencyKey: 'card-pdf-test-earlier', externalId: null, source: 'API' },
    });

    await processCsvImport({ bytes: PDF_BYTES, filename: 'SCC_1010774842_20260831.pdf', accountId, dryRun: false });

    expect(await prisma.transaction.count({ where: { accountId, amount: '-128.50' } })).toBe(2);
  });
});
