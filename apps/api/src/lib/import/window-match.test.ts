import { describe, expect, it } from 'vitest';

import { findWindowMatch, indexCandidates, type WindowCandidate } from './window-match';

const candidate = (id: string, date: string, amount = '-65508.94'): WindowCandidate => ({
  id,
  date: new Date(`${date}T00:00:00.000Z`),
  amount,
  currency: 'CZK',
});

const row = (date: string, amount = '-65508.94') => ({ date: new Date(`${date}T00:00:00.000Z`), amount, currency: 'CZK' });

describe('findWindowMatch', () => {
  it('matches a notification dated a day before the bank booking date', () => {
    const index = indexCandidates([candidate('a', '2026-11-01')]);

    expect(findWindowMatch(index, row('2026-11-02'), new Set())).toBe('a');
  });

  it('ignores a candidate outside the window', () => {
    const index = indexCandidates([candidate('a', '2026-11-01')]);

    expect(findWindowMatch(index, row('2026-11-09'), new Set())).toBeNull();
  });

  it('matches a card payment that settled five days after the notification', () => {
    const index = indexCandidates([candidate('a', '2026-10-15', '-4500')]);

    expect(findWindowMatch(index, row('2026-10-20', '-4500'), new Set())).toBe('a');
    expect(findWindowMatch(index, row('2026-10-21', '-4500'), new Set())).toBeNull();
  });

  it('ignores a different amount', () => {
    const index = indexCandidates([candidate('a', '2026-11-01')]);

    expect(findWindowMatch(index, row('2026-11-01', '-65508.95'), new Set())).toBeNull();
  });

  it('skips candidates already claimed by another row', () => {
    const index = indexCandidates([candidate('a', '2026-11-01')]);

    expect(findWindowMatch(index, row('2026-11-02'), new Set(['a']))).toBeNull();
  });

  it('prefers the closest date', () => {
    const index = indexCandidates([candidate('far', '2026-10-30'), candidate('near', '2026-11-01')]);

    expect(findWindowMatch(index, row('2026-11-02'), new Set())).toBe('near');
  });

  it('takes the first of several same-day candidates, which are interchangeable', () => {
    const index = indexCandidates([candidate('a', '2026-11-05', '155'), candidate('b', '2026-11-05', '155')]);

    expect(findWindowMatch(index, row('2026-11-05', '155'), new Set())).toBe('a');
  });

  it('refuses a tie between two different days', () => {
    const index = indexCandidates([candidate('before', '2026-11-01'), candidate('after', '2026-11-03')]);

    expect(findWindowMatch(index, row('2026-11-02'), new Set())).toBeNull();
  });
});
