/**
 * Finds payments that repeat month after month — a subscription, a salary, a
 * standing order into savings — so Orbit can offer to track them instead of a
 * person entering each one by hand. Pure: the caller supplies the rows and
 * today's date.
 *
 * A series is the same counterparty on the same account, at a similar amount,
 * on a similar day of the month, in two consecutive months (or three months
 * with a gap), the latest one recently. A shop visited many times a month is never a series, even if
 * two visits happen to look alike.
 */

export type RecurringKind = 'INCOME' | 'EXPENSE' | 'SAVINGS';

export interface DetectionRow {
  id: string;
  kind: RecurringKind;
  /** Account the money left (expense, savings) or arrived on (income). */
  accountId: string;
  /** Savings only: the account the money went to. */
  targetAccountId: string | null;
  /** Identifies the counterparty: normalized merchant, a counter account, or the target account. */
  groupKey: string;
  /** Display name for the counterparty. */
  label: string;
  date: Date;
  /** Always positive, in CZK. */
  amount: number;
  categoryId: string | null;
}

export interface DetectedSeries {
  kind: RecurringKind;
  fingerprint: string;
  accountId: string;
  targetAccountId: string | null;
  groupKey: string;
  label: string;
  amount: number;
  dueDay: number;
  categoryId: string | null;
  occurrences: { id: string; date: Date; amount: number }[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** The latest payment must be this recent for the series to still be running. */
export const MAX_SILENCE_DAYS = 45;
export const DAY_TOLERANCE = 5;
const AMOUNT_TOLERANCE_RATIO = 0.1;
const AMOUNT_TOLERANCE_MIN = 2;
/** A counterparty paid more often than this per active month is a shop, not a bill. */
const MAX_ROWS_PER_MONTH = 2;

function monthIndex(date: Date): number {
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

function isLastDayOfMonth(date: Date): boolean {
  return new Date(date.getTime() + DAY_MS).getUTCDate() === 1;
}

/** Days apart within a month; the 30th and the 31st are both "the last day". */
export function dayDistance(a: Date, b: Date): number {
  if (isLastDayOfMonth(a) && isLastDayOfMonth(b)) return 0;
  const diff = Math.abs(a.getUTCDate() - b.getUTCDate());
  return Math.min(diff, 31 - diff);
}

export function similarAmount(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(AMOUNT_TOLERANCE_MIN, Math.max(a, b) * AMOUNT_TOLERANCE_RATIO);
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? 0;
}

export function seriesFingerprint(row: Pick<DetectionRow, 'kind' | 'accountId' | 'targetAccountId' | 'groupKey'>): string {
  return [row.kind, row.accountId, row.targetAccountId ?? '', row.groupKey].join('|');
}

export function detectRecurringSeries(rows: readonly DetectionRow[], today: Date): DetectedSeries[] {
  const groups = new Map<string, DetectionRow[]>();
  for (const row of rows) {
    if (!row.groupKey) continue;
    const key = seriesFingerprint(row);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  const found: DetectedSeries[] = [];
  for (const [fingerprint, group] of groups) {
    const sorted = [...group].sort((a, b) => b.date.getTime() - a.date.getTime());
    const anchor = sorted[0];
    if (!anchor || today.getTime() - anchor.date.getTime() > MAX_SILENCE_DAYS * DAY_MS) continue;

    const activeMonths = new Set(sorted.map((row) => monthIndex(row.date)));
    if (sorted.length / activeMonths.size > MAX_ROWS_PER_MONTH) continue;

    // One payment per month: the one closest to the latest in amount.
    const byMonth = new Map<number, DetectionRow>();
    for (const row of sorted) {
      if (!similarAmount(row.amount, anchor.amount) || dayDistance(row.date, anchor.date) > DAY_TOLERANCE) continue;
      const month = monthIndex(row.date);
      const current = byMonth.get(month);
      if (!current || Math.abs(row.amount - anchor.amount) < Math.abs(current.amount - anchor.amount)) byMonth.set(month, row);
    }

    const months = [...byMonth.keys()].sort((a, b) => b - a);
    if (months.length < 2) continue;
    // Two hits must be back to back; a skipped month needs a third hit to rule out coincidence.
    const latestGap = (months[0] ?? 0) - (months[1] ?? 0);
    if (latestGap > 2 || (latestGap === 2 && months.length < 3)) continue;

    const occurrences = months.map((month) => byMonth.get(month)!).map((row) => ({ id: row.id, date: row.date, amount: row.amount }));
    const days = occurrences.map((row) => (isLastDayOfMonth(row.date) ? 31 : row.date.getUTCDate()));
    const categories = new Map<string, number>();
    for (const month of months) {
      const categoryId = byMonth.get(month)?.categoryId;
      if (categoryId) categories.set(categoryId, (categories.get(categoryId) ?? 0) + 1);
    }

    found.push({
      kind: anchor.kind,
      fingerprint,
      accountId: anchor.accountId,
      targetAccountId: anchor.targetAccountId,
      groupKey: anchor.groupKey,
      label: anchor.label,
      amount: Math.round(median(occurrences.slice(0, 3).map((row) => row.amount)) * 100) / 100,
      dueDay: Math.round(median(days)),
      categoryId: [...categories.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
      occurrences,
    });
  }

  return found.sort((a, b) => b.amount - a.amount);
}
