import { describe, expect, it } from 'vitest';

import { Prisma } from '@orbit-api/lib/generated/prisma/client';

import { matchTransfers, type TransferCandidate } from './transfer-matching';

const d = (value: string): Prisma.Decimal => new Prisma.Decimal(value);

function candidate(id: string, accountId: string, date: string, amount: string, currency = 'CZK'): TransferCandidate {
  return { id, accountId, date: new Date(date), amountCzk: d(amount), currency };
}

describe('matchTransfers', () => {
  it('pairs a payment only with a deposit on the account its symbol names', () => {
    const payment = { ...candidate('pay', 'main', '2026-11-05T00:00:00Z', '-4000'), allowedPartnerAccountIds: new Set(['housing']) };
    const result = matchTransfers([payment, candidate('portfolio-in', 'portfolio', '2026-11-05T00:00:00Z', '4000')]);

    expect(result.pairs).toEqual([]);
    expect(
      matchTransfers([payment, candidate('portfolio-in', 'portfolio', '2026-11-05T00:00:00Z', '4000'), candidate('housing-in', 'housing', '2026-11-06T00:00:00Z', '4000')]).pairs,
    ).toEqual([['pay', 'housing-in']]);
  });

  it('matches the real July case: savings out, current in', () => {
    const result = matchTransfers([
      candidate('out', 'savings', '2026-07-15T00:00:00Z', '-13700'),
      candidate('in', 'current', '2026-07-15T00:00:00Z', '13700'),
    ]);

    expect(result.pairs).toEqual([['out', 'in']]);
    expect(result.ambiguous).toEqual([]);
  });

  it('matches within the date window, not only same-day', () => {
    const result = matchTransfers([
      candidate('out', 'a', '2026-07-15T00:00:00Z', '-1000'),
      candidate('in', 'b', '2026-07-17T00:00:00Z', '1000'),
    ]);

    expect(result.pairs).toEqual([['out', 'in']]);
  });

  it('does not match outside the date window', () => {
    const result = matchTransfers([
      candidate('out', 'a', '2026-07-15T00:00:00Z', '-1000'),
      candidate('in', 'b', '2026-07-20T00:00:00Z', '1000'),
    ]);

    expect(result.pairs).toEqual([]);
    expect(result.ambiguous).toEqual([]);
  });

  it('does not match legs on the same account', () => {
    // Two rows on the same account can never be two legs of one transfer.
    const result = matchTransfers([
      candidate('out', 'a', '2026-07-15T00:00:00Z', '-1000'),
      candidate('in', 'a', '2026-07-15T00:00:00Z', '1000'),
    ]);

    expect(result.pairs).toEqual([]);
  });

  it('refuses to guess when the same amount could pair two ways', () => {
    // Two identical transfers in the same week: which -1000 goes with which
    // +1000 is genuinely unknowable from amount and date alone.
    const result = matchTransfers([
      candidate('out1', 'a', '2026-07-14T00:00:00Z', '-1000'),
      candidate('out2', 'a', '2026-07-16T00:00:00Z', '-1000'),
      candidate('in1', 'b', '2026-07-15T00:00:00Z', '1000'),
      candidate('in2', 'b', '2026-07-17T00:00:00Z', '1000'),
    ]);

    expect(result.pairs).toEqual([]);
    expect(new Set(result.ambiguous)).toEqual(new Set(['out1', 'out2', 'in1', 'in2']));
  });

  it('catches ambiguity introduced from the incoming side too', () => {
    // One outgoing leg has exactly one candidate, but that candidate itself
    // has a second suitor — the reverse check must catch this, not just the
    // forward one.
    const result = matchTransfers([
      candidate('out1', 'a', '2026-07-15T00:00:00Z', '-500'),
      candidate('in', 'b', '2026-07-15T00:00:00Z', '500'),
      candidate('out2', 'c', '2026-07-16T00:00:00Z', '-500'),
    ]);

    expect(result.pairs).toEqual([]);
    expect(new Set(result.ambiguous)).toEqual(new Set(['out1', 'in', 'out2']));
  });

  it('matches an unambiguous pair even when other unrelated pairs exist', () => {
    const result = matchTransfers([
      candidate('out1', 'a', '2026-07-01T00:00:00Z', '-1000'),
      candidate('in1', 'b', '2026-07-01T00:00:00Z', '1000'),
      candidate('out2', 'a', '2026-08-01T00:00:00Z', '-2000'),
      candidate('in2', 'b', '2026-08-01T00:00:00Z', '2000'),
    ]);

    expect(new Set(result.pairs.map((pair) => pair.join(':')))).toEqual(new Set(['out1:in1', 'out2:in2']));
    expect(result.ambiguous).toEqual([]);
  });

  it('never lets one leg appear in more than one pair', () => {
    const result = matchTransfers([
      candidate('out1', 'a', '2026-07-01T00:00:00Z', '-1000'),
      candidate('in1', 'b', '2026-07-01T00:00:00Z', '1000'),
      candidate('out2', 'a', '2026-08-15T00:00:00Z', '-1000'),
      candidate('in2', 'b', '2026-08-15T00:00:00Z', '1000'),
    ]);

    const usedLegs = result.pairs.flat();

    expect(new Set(usedLegs).size).toBe(usedLegs.length);
    expect(result.pairs).toHaveLength(2);
  });

  it('is order-independent', () => {
    const a = matchTransfers([
      candidate('out', 'x', '2026-07-15T00:00:00Z', '-1000'),
      candidate('in', 'y', '2026-07-15T00:00:00Z', '1000'),
    ]);
    const b = matchTransfers([
      candidate('in', 'y', '2026-07-15T00:00:00Z', '1000'),
      candidate('out', 'x', '2026-07-15T00:00:00Z', '-1000'),
    ]);

    expect(a).toEqual(b);
  });

  it('ignores a lone leg with no counterpart at all', () => {
    const result = matchTransfers([candidate('out', 'a', '2026-07-15T00:00:00Z', '-1000')]);

    expect(result.pairs).toEqual([]);
    expect(result.ambiguous).toEqual([]);
  });

  it('handles an empty input', () => {
    expect(matchTransfers([])).toEqual({ pairs: [], ambiguous: [] });
  });

  it('respects a custom window', () => {
    const candidates = [
      candidate('out', 'a', '2026-07-01T00:00:00Z', '-1000'),
      candidate('in', 'b', '2026-07-05T00:00:00Z', '1000'),
    ];

    expect(matchTransfers(candidates, 3).pairs).toEqual([]);
    expect(matchTransfers(candidates, 4).pairs).toEqual([['out', 'in']]);
  });
});

describe('matchTransfers cross-currency tolerance', () => {
  it('matches a cross-currency pair within the 2% spread tolerance', () => {
    // The real case from this session: EUR leg's amountCzk (ECB reference
    // rate) vs the CZK leg's amountCzk (the bank's own applied rate).
    const result = matchTransfers([
      candidate('out', 'eur-account', '2026-08-21T00:00:00Z', '-12058.00', 'EUR'),
      candidate('in', 'czk-account', '2026-08-21T00:00:00Z', '12036.05', 'CZK'),
    ]);

    expect(result.pairs).toEqual([['out', 'in']]);
    expect(result.ambiguous).toEqual([]);
  });

  it('does not match a cross-currency pair beyond the tolerance', () => {
    const result = matchTransfers([
      candidate('out', 'eur-account', '2026-08-21T00:00:00Z', '-1000.00', 'EUR'),
      candidate('in', 'czk-account', '2026-08-21T00:00:00Z', '1030.00', 'CZK'), // 3% gap
    ]);

    expect(result.pairs).toEqual([]);
    expect(result.ambiguous).toEqual([]);
  });

  it('still requires exact equality for a same-currency pair, even close', () => {
    const result = matchTransfers([
      candidate('out', 'a', '2026-08-21T00:00:00Z', '-1000.00', 'CZK'),
      candidate('in', 'b', '2026-08-21T00:00:00Z', '1000.50', 'CZK'), // within 2%, but same currency
    ]);

    expect(result.pairs).toEqual([]);
    expect(result.ambiguous).toEqual([]);
  });

  it('marks an ambiguous cross-currency case when two candidates fall within tolerance', () => {
    const result = matchTransfers([
      candidate('out', 'eur-account', '2026-08-21T00:00:00Z', '-1000.00', 'EUR'),
      candidate('in1', 'czk-account', '2026-08-21T00:00:00Z', '1005.00', 'CZK'),
      candidate('in2', 'czk-account-2', '2026-08-22T00:00:00Z', '1010.00', 'CZK'),
    ]);

    expect(result.pairs).toEqual([]);
    expect(new Set(result.ambiguous)).toEqual(new Set(['out', 'in1', 'in2']));
  });
});

describe('matchTransfers with unanchored partner rows', () => {
  const unanchored = (id: string, accountId: string, date: string, amount: string, currency = 'CZK'): TransferCandidate => ({
    ...candidate(id, accountId, date, amount, currency),
    anchored: false,
  });

  it('pairs a flagged leg with an ordinary row that carries no counterparty account', () => {
    const result = matchTransfers([
      candidate('in', 't212', '2026-11-25T00:00:00Z', '7000'),
      unanchored('out', 'main', '2026-11-25T00:00:00Z', '-7000'),
    ]);

    expect(result.pairs).toEqual([['out', 'in']]);
  });

  it('never pairs two unanchored rows with each other', () => {
    const result = matchTransfers([
      unanchored('out', 'a', '2026-11-25T00:00:00Z', '-7000'),
      unanchored('in', 'b', '2026-11-25T00:00:00Z', '7000'),
    ]);

    expect(result.pairs).toEqual([]);
  });

  it('prefers the unanchored row nearest in date over a coincidence a day further away', () => {
    const result = matchTransfers([
      candidate('in', 't212', '2026-11-16T00:00:00Z', '1000'),
      unanchored('bank', 'main', '2026-11-16T00:00:00Z', '-1000'),
      unanchored('card', 'credit', '2026-11-15T00:00:00Z', '-1000'),
    ]);

    expect(result.pairs).toEqual([['bank', 'in']]);
  });

  it('abstains when two unanchored rows are equally near', () => {
    const result = matchTransfers([
      candidate('in', 't212', '2026-11-16T00:00:00Z', '1000'),
      unanchored('before', 'main', '2026-11-15T00:00:00Z', '-1000'),
      unanchored('after', 'credit', '2026-11-17T00:00:00Z', '-1000'),
    ]);

    expect(result.pairs).toEqual([]);
    expect(result.ambiguous).toContain('in');
  });

  it('matches across currencies within the spread tolerance', () => {
    const result = matchTransfers([
      candidate('eur', 'eur', '2026-11-20T00:00:00Z', '-12234.5', 'EUR'),
      unanchored('czk', 'main', '2026-11-20T00:00:00Z', '12207.45'),
    ]);

    expect(result.pairs).toEqual([['eur', 'czk']]);
  });
});
