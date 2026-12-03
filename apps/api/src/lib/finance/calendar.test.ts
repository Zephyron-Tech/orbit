import { describe, expect, it } from 'vitest';

import { dateInMonth, detectBrand, fallbackIcon, inferDay, insuranceDayInMonth, parseMonth, statusFor, typicalAmount } from './calendar';

const d = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);

describe('parseMonth', () => {
  it('reads a month and its length', () => {
    expect(parseMonth('2027-02')?.daysInMonth).toBe(28);
    expect(parseMonth('2026-12')?.to.toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('rejects anything else', () => {
    expect(parseMonth('2026-13')).toBeNull();
    expect(parseMonth('12/2026')).toBeNull();
  });
});

describe('dateInMonth', () => {
  it('moves a due day past the month end onto its last day', () => {
    expect(dateInMonth(parseMonth('2027-02')!, 31).toISOString().slice(0, 10)).toBe('2027-02-28');
  });
});

describe('inferDay', () => {
  it('takes the median of the most recent days', () => {
    expect(inferDay([d('2026-08-07'), d('2026-09-07'), d('2026-10-07'), d('2026-11-06')])).toBe(7);
  });

  it('treats a month-end payment as the last day of every month', () => {
    expect(inferDay([d('2026-09-30'), d('2026-10-31'), d('2026-11-30')])).toBe(31);
  });

  it('knows nothing without history', () => {
    expect(inferDay([])).toBeNull();
  });
});

describe('typicalAmount', () => {
  it('ignores one odd payment', () => {
    expect(typicalAmount([{ date: d('2026-09-07'), amount: 49492 }, { date: d('2026-10-07'), amount: 49769 }, { date: d('2026-11-06'), amount: 53179 }])).toBe(49769);
  });
});

describe('statusFor', () => {
  const due = d('2026-12-10');

  it('is done once money moved, whatever the date', () => {
    expect(statusFor({ done: true, due, graceDays: 3, today: d('2026-12-01'), checkable: true })).toBe('DONE');
  });

  it('is due a few days ahead, upcoming further out', () => {
    expect(statusFor({ done: false, due, graceDays: 3, today: d('2026-12-08'), checkable: true })).toBe('DUE');
    expect(statusFor({ done: false, due, graceDays: 3, today: d('2026-12-01'), checkable: true })).toBe('UPCOMING');
  });

  it('is late only after the tolerance, and only when it can be checked', () => {
    expect(statusFor({ done: false, due, graceDays: 3, today: d('2026-12-13'), checkable: true })).toBe('DUE');
    expect(statusFor({ done: false, due, graceDays: 3, today: d('2026-12-14'), checkable: true })).toBe('LATE');
    expect(statusFor({ done: false, due, graceDays: 3, today: d('2026-12-14'), checkable: false })).toBe('SCHEDULED');
  });
});

describe('insuranceDayInMonth', () => {
  it('falls on the anniversary month of an annual policy', () => {
    expect(insuranceDayInMonth(d('2026-01-21'), 'ANNUAL', parseMonth('2027-01')!)).toBe(21);
    expect(insuranceDayInMonth(d('2026-01-21'), 'ANNUAL', parseMonth('2026-12')!)).toBeNull();
  });

  it('repeats every six months for a semi-annual one', () => {
    expect(insuranceDayInMonth(d('2026-04-30'), 'SEMI_ANNUAL', parseMonth('2026-10')!)).toBe(30);
    expect(insuranceDayInMonth(d('2026-08-31'), 'SEMI_ANNUAL', parseMonth('2027-02')!)).toBe(28);
  });

  it('never falls before the policy starts', () => {
    expect(insuranceDayInMonth(d('2026-04-15'), 'MONTHLY', parseMonth('2026-03')!)).toBeNull();
  });
});

describe('detectBrand', () => {
  it('finds the brand in the name or in a merchant it was paid to', () => {
    expect(detectBrand(['Hudba', 'Spotify - Petr'])).toBe('spotify');
    expect(detectBrand(['Výplata ČEZ'])).toBe('cez');
    expect(detectBrand(['YouTube Premium', 'REJMAN IVO'])).toBe('youtube');
    expect(detectBrand(['Nájem a služby'])).toBeNull();
  });
});

describe('fallbackIcon', () => {
  it('picks a glyph that says what the payment is', () => {
    expect(fallbackIcon('EXPENSE', ['Nájem a služby'])).toBe('home');
    expect(fallbackIcon('EXPENSE', ['PilsFree internet'])).toBe('wifi');
    expect(fallbackIcon('INCOME', ['Libor – příspěvek na bydlení'])).toBe('person');
    expect(fallbackIcon('INVESTMENT', ['T212'])).toBe('invest');
  });
});
