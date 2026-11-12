import { createHash } from 'node:crypto';

import { parse } from 'csv-parse/sync';

import { parseCzechDate } from './dates';
import { parseCzechAmount } from './numbers';
import { CsvStructureError, type CsvParseResult, type ParseFailure, type ParsedTransaction } from './types';

/**
 * Portu "Peníze / Peněženka a transakce / Historie" CSV export, semicolon
 * separated. Header matched exactly so a renamed column fails loudly.
 *
 * Only cash that crosses the household boundary becomes a transaction. A
 * brokerage's buys, sells and currency conversions shuffle value inside the
 * account (its worth comes from a balance snapshot, not from summing rows), so
 * they are counted as ignored instead. A row type this parser has never seen
 * fails visibly rather than being guessed at — dividends and fees, for example,
 * are not wired up until a real export shows how they are labelled.
 */
const COLUMNS = {
  date: 'Datum',
  name: 'Název',
  type: 'Typ',
  symbol: 'Symbol',
  isin: 'ISIN',
  quantity: 'Kusy / Pozice',
  description: 'Popis',
  price: 'Cena',
  value: 'Hodnota',
  currency: 'Měna',
  withholdingTax: 'Srážková daň',
  grossDividend: 'Hrubá výše dividendy',
} as const;

const REQUIRED_COLUMNS: readonly string[] = Object.values(COLUMNS);

const DEPOSIT_PATTERN = /^Vklad\b/i;
const WITHDRAWAL_PATTERN = /^Výběr\b/i;
const INTERNAL_TRADE_PATTERN = /^(Nákup|Prodej|Forex)\b/i;

function cell(row: Record<string, string>, column: string): string {
  return (row[column] ?? '').trim();
}

/**
 * The export has no transaction reference, so one is built from the row itself.
 * Identical rows (same day, type, amount) are told apart by their ordinal among
 * the identical rows of the file; a whole-day export always contains all of
 * them, so the same row gets the same ordinal in any overlapping export.
 */
function rowDigest(row: Record<string, string>): string {
  const content = REQUIRED_COLUMNS.map((column) => cell(row, column)).join('|');

  return createHash('sha256').update(content).digest('hex');
}

export function parsePortuCsv(text: string): CsvParseResult {
  const rows = parse(text, {
    delimiter: ';',
    columns: true,
    skip_empty_lines: true,
    trim: false,
    bom: true,
    relax_column_count: false,
  }) as Record<string, string>[];

  const header = rows[0];

  if (!header) {
    throw new CsvStructureError('The CSV export contains no data rows');
  }

  const missing = REQUIRED_COLUMNS.filter((column) => !(column in header));

  if (missing.length > 0) {
    throw new CsvStructureError(`Unexpected Portu export format, missing columns: ${missing.join(', ')}`);
  }

  const transactions: ParsedTransaction[] = [];
  const failures: ParseFailure[] = [];
  const ordinals = new Map<string, number>();
  let ignoredCount = 0;

  rows.forEach((row, index) => {
    // +2: the header is line 1 and the index is zero-based.
    const rowNumber = index + 2;

    try {
      const type = cell(row, COLUMNS.type);

      if (INTERNAL_TRADE_PATTERN.test(type)) {
        ignoredCount += 1;
        return;
      }

      const isDeposit = DEPOSIT_PATTERN.test(type);
      const isWithdrawal = WITHDRAWAL_PATTERN.test(type);

      if (!isDeposit && !isWithdrawal) {
        throw new Error(`Unsupported Portu transaction type: "${type}"`);
      }

      const amount = parseCzechAmount(cell(row, COLUMNS.value));
      const isNegative = amount.startsWith('-');

      // The sign is the source's own statement of direction; a mismatch means
      // the label was misread, and guessing would corrupt the balance.
      if (isDeposit === isNegative) {
        throw new Error(`Amount sign contradicts transaction type "${type}"`);
      }

      const digest = rowDigest(row);
      const ordinal = (ordinals.get(digest) ?? 0) + 1;
      ordinals.set(digest, ordinal);

      transactions.push({
        externalId: `portu:${digest}:${ordinal}`,
        date: parseCzechDate(cell(row, COLUMNS.date)),
        amount,
        currency: cell(row, COLUMNS.currency).toUpperCase() || 'CZK',
        merchant: isDeposit ? 'Portu vklad' : 'Portu výběr',
        description: type,
        counterAccount: null,
        sourceCategory: null,
        kind: 'PENDING_TRANSFER',
        raw: row,
      });
    } catch (error: unknown) {
      failures.push({
        rowNumber,
        reason: error instanceof Error ? error.message : 'Unknown parsing error',
        raw: row,
      });
    }
  });

  return {
    provider: 'PORTU',
    sourceAccountId: null,
    sourceCardLast4: null,
    transactions,
    failures,
    ignoredCount,
  };
}
