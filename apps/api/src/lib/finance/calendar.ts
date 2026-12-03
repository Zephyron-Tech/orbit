import { normalizeMerchant } from './idempotency';

/**
 * Schedule math for the money calendar: when a recurring payment falls in a
 * given month and what state it is in. Pure: the caller supplies the rows and
 * the current day.
 */

export type CalendarKind = 'INCOME' | 'EXPENSE' | 'INVESTMENT' | 'INSURANCE';
/** DONE: money moved. LATE: due date plus tolerance passed without it. DUE: due within the next few days. UPCOMING: later. SCHEDULED: past, but nothing to check it against. */
export type CalendarStatus = 'DONE' | 'LATE' | 'DUE' | 'UPCOMING' | 'SCHEDULED';
/** Shown instead of a logo when no brand matches. */
export type CalendarIcon = 'home' | 'wifi' | 'bank' | 'person' | 'car' | 'motorcycle' | 'salary' | 'invest' | 'receipt';

export const DUE_SOON_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface MonthBounds {
  year: number;
  /** 1-12 */
  month: number;
  from: Date;
  /** Exclusive. */
  to: Date;
  daysInMonth: number;
}

export function parseMonth(value: string): MonthBounds | null {
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12 || year < 2000 || year > 2100) return null;
  const from = new Date(Date.UTC(year, month - 1, 1));
  const to = new Date(Date.UTC(year, month, 1));
  return { year, month, from, to, daysInMonth: Math.round((to.getTime() - from.getTime()) / DAY_MS) };
}

export function monthKey(date: Date): string {
  return date.toISOString().slice(0, 7);
}

/** A due day of 31 lands on the last day of a shorter month. */
export function dateInMonth(bounds: MonthBounds, day: number): Date {
  return new Date(Date.UTC(bounds.year, bounds.month - 1, Math.min(Math.max(day, 1), bounds.daysInMonth)));
}

/** The usual day of the month a payment arrives, from its most recent occurrences. */
export function inferDay(dates: readonly Date[], sample = 4): number | null {
  if (dates.length === 0) return null;
  const recent = [...dates].sort((a, b) => b.getTime() - a.getTime()).slice(0, sample);
  // A month-end fee lands on the 30th one month and the 31st the next: it is "the last day".
  if (recent.length > 1 && recent.every((date) => new Date(date.getTime() + DAY_MS).getUTCDate() === 1)) return 31;
  const days = recent.map((date) => date.getUTCDate()).sort((a, b) => a - b);
  return days[Math.floor((days.length - 1) / 2)] ?? null;
}

/** Median of the most recent amounts: one odd payment does not move the expectation. */
export function typicalAmount(rows: readonly { date: Date; amount: number }[], sample = 3): number | null {
  if (rows.length === 0) return null;
  const amounts = [...rows]
    .sort((a, b) => b.date.getTime() - a.date.getTime())
    .slice(0, sample)
    .map((row) => row.amount)
    .sort((a, b) => a - b);
  return amounts[Math.floor((amounts.length - 1) / 2)] ?? null;
}

export function statusFor(input: { done: boolean; due: Date; graceDays: number; today: Date; checkable: boolean }): CalendarStatus {
  if (input.done) return 'DONE';
  const dueTime = input.due.getTime();
  const today = input.today.getTime();
  if (today > dueTime + input.graceDays * DAY_MS) return input.checkable ? 'LATE' : 'SCHEDULED';
  if (today >= dueTime - DUE_SOON_DAYS * DAY_MS) return 'DUE';
  return 'UPCOMING';
}

const STEP_MONTHS = { ANNUAL: 12, SEMI_ANNUAL: 6, MONTHLY: 1 } as const;

/** Day of the month an insurance instalment falls on, or null when none does this month. */
export function insuranceDayInMonth(startDate: Date, frequency: keyof typeof STEP_MONTHS, bounds: MonthBounds): number | null {
  const startIndex = startDate.getUTCFullYear() * 12 + startDate.getUTCMonth();
  const index = bounds.year * 12 + bounds.month - 1;
  if (index < startIndex) return null;
  if ((index - startIndex) % STEP_MONTHS[frequency] !== 0) return null;
  return Math.min(startDate.getUTCDate(), bounds.daysInMonth);
}

const BRAND_PATTERNS: [RegExp, string][] = [
  [/\bSPOTIFY\b/, 'spotify'],
  [/\bAPPLE\b|\bICLOUD\b/, 'apple'],
  [/\bYOUTUBE\b/, 'youtube'],
  [/\bVODAFONE\b/, 'vodafone'],
  [/\bSKYSHOWTIME\b/, 'skyshowtime'],
  [/\bTV NOVA\b|\bVOYO\b|\bONEPLAY\b/, 'nova'],
  [/\bCEZ\b/, 'cez'],
  [/\bTRADING ?212\b|\bT212\b/, 'trading212'],
  [/\bPORTU\b/, 'portu'],
  [/\bGENERALI\b/, 'generali'],
];

/** A logo the clients ship for this payment, from its name and the merchants it was paid to. */
export function detectBrand(texts: readonly (string | null | undefined)[]): string | null {
  const haystack = texts.map((text) => normalizeMerchant(text)).join(' | ');
  return BRAND_PATTERNS.find(([pattern]) => pattern.test(haystack))?.[1] ?? null;
}

/** Fallback glyph when no logo matches. */
export function fallbackIcon(kind: CalendarKind, texts: readonly (string | null | undefined)[]): CalendarIcon {
  const haystack = texts.map((text) => normalizeMerchant(text)).join(' | ');
  if (kind === 'INVESTMENT') return 'invest';
  if (/NAJEM|BYDLENI|HYPOTEK/.test(haystack) && kind === 'EXPENSE') return 'home';
  if (/INTERNET|PILSFREE|WIFI/.test(haystack)) return 'wifi';
  if (/VEDENI UCTU|POPLATEK|BANK/.test(haystack)) return 'bank';
  if (kind === 'INCOME') return /VYPLATA|MZDA|PLAT\b/.test(haystack) ? 'salary' : 'person';
  return 'receipt';
}
