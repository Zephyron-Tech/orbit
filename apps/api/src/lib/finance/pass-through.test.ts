import { describe, expect, it } from 'vitest';

import { Prisma } from '@orbit-api/lib/generated/prisma/client';

import { findPassThroughPairs, type PassThroughCandidate } from './pass-through';

function row(id: string, accountId: string, date: string, amount: string, merchant: string | null, description: string | null = null): PassThroughCandidate {
  return { id, accountId, date: new Date(`${date}T00:00:00Z`), amountCzk: new Prisma.Decimal(amount), merchant, description };
}

describe('findPassThroughPairs', () => {
  it('pairs cash sent with a request to withdraw it and the withdrawal', () => {
    expect(
      findPassThroughPairs([
        row('in', 'main', '2026-11-28', '8000', 'OKAMŽITÁ ÚHRADA, DOM-AVIZO:Vybrat prosím, VS: 20020728'),
        row('out', 'main', '2026-11-28', '-8000', 'Platba kartou'),
      ]),
    ).toEqual([['in', 'out']]);
  });

  it('pairs a currency swap with the same person across accounts', () => {
    expect(
      findPassThroughPairs([
        row('eur', 'eur-account', '2026-11-04', '10896.39', 'VANDLÍČKOVÁ JANA'),
        row('czk', 'main', '2026-11-04', '-10900', 'VANDLÍČKOVÁ JANA'),
      ]),
    ).toEqual([['eur', 'czk']]);
  });

  it('leaves unrelated payees, generic labels and different amounts alone', () => {
    expect(
      findPassThroughPairs([
        row('a', 'main', '2026-11-04', '5000', 'VANDLÍČKOVÁ JANA'),
        row('b', 'main', '2026-11-04', '-5000', 'ALZA'),
        row('c', 'main', '2026-11-05', '300', 'OKAMŽITÁ ÚHRADA'),
        row('d', 'main', '2026-11-05', '-300', 'OKAMŽITÁ ÚHRADA'),
        row('e', 'main', '2026-11-16', '1633', 'GymBeam'),
        row('f', 'main', '2026-11-16', '-1732', 'GymBeam'),
      ]),
    ).toEqual([]);
  });

  it('requires the withdrawal on the same account, for the exact amount, within the window', () => {
    expect(
      findPassThroughPairs([
        row('in', 'main', '2026-11-01', '8000', 'X', 'vybrat prosím'),
        row('other-account', 'card', '2026-11-01', '-8000', 'ATM'),
        row('off-by-one', 'main', '2026-11-01', '-7999', 'ATM'),
        row('too-late', 'main', '2026-11-10', '-8000', 'ATM'),
      ]),
    ).toEqual([]);
  });

  it('does not guess between two equally near candidates', () => {
    expect(
      findPassThroughPairs([
        row('in', 'main', '2026-11-04', '1000', 'JANA'),
        row('out1', 'main', '2026-11-03', '-1000', 'JANA'),
        row('out2', 'main', '2026-11-05', '-1000', 'JANA'),
      ]),
    ).toEqual([]);
  });
});
