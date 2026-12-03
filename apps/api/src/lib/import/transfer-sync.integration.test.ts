/**
 * Integration test for automatic transfer matching. Requires a running
 * database (`npm run db:up`); excluded from the default unit-test run.
 *
 * Uses the real July amounts and dates (13 700 CZK moved from savings to
 * current on 15 July) rather than the anonymized statement fixtures: those
 * two files share one anonymized account number by construction (see
 * `scripts/anonymize-moneta-statement.ts`), which collides with the
 * `@@unique([provider, externalId])` constraint on `Account` — a pre-existing
 * fixture limitation unrelated to transfer matching itself.
 */
import { Prisma } from '@orbit-api/lib/generated/prisma/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { prisma } from '@orbit-api/lib/db/prisma';

import { matchPendingTransfers } from './transfer-sync';

let currentAccountId = '';
let savingsAccountId = '';

beforeEach(async () => {
  const current = await prisma.account.create({
    data: { name: 'Transfer test current', type: 'CHECKING', provider: 'MONETA', externalId: '990000001/0600' },
  });
  const savings = await prisma.account.create({
    data: { name: 'Transfer test savings', type: 'SAVINGS', provider: 'MONETA', externalId: '990000002/0600' },
  });

  currentAccountId = current.id;
  savingsAccountId = savings.id;
});

afterEach(async () => {
  await prisma.transaction.deleteMany({ where: { accountId: { in: [currentAccountId, savingsAccountId] } } });
  await prisma.transfer.deleteMany({ where: { legs: { none: {} } } });
  await prisma.account.deleteMany({ where: { id: { in: [currentAccountId, savingsAccountId] } } });
});

/** A minimal CSV-import-shaped row, inserted directly to skip the parser. */
function leg(accountId: string, amount: string, date: string, ref: string) {
  return {
    accountId,
    date: new Date(date),
    amount: new Prisma.Decimal(amount),
    amountCzk: new Prisma.Decimal(amount),
    currency: 'CZK',
    kind: 'INTERNAL_TRANSFER' as const,
    source: 'CSV_IMPORT' as const,
    idempotencyKey: ref,
    externalId: ref,
    merchant: 'VANDLÍČEK JAN',
  };
}

describe('matchPendingTransfers', () => {
  it('matches the real July pair: savings out, current in', async () => {
    await prisma.transaction.createMany({
      data: [
        leg(savingsAccountId, '-13700', '2026-07-15T00:00:00Z', 'test-out-13700'),
        leg(currentAccountId, '13700', '2026-07-15T00:00:00Z', 'test-in-13700'),
      ],
    });

    const result = await matchPendingTransfers();

    expect(result.matched).toBe(1);
    expect(result.ambiguous).toBe(0);

    const legs = await prisma.transaction.findMany({
      where: { accountId: { in: [currentAccountId, savingsAccountId] } },
      select: { transferId: true },
    });

    expect(legs.every((row) => row.transferId !== null)).toBe(true);
    expect(new Set(legs.map((row) => row.transferId)).size).toBe(1);

    const transfers = await prisma.transfer.findMany({ where: { legs: { some: { accountId: savingsAccountId } } } });
    expect(transfers).toHaveLength(1);
  });

  it('is idempotent: running it again touches nothing new', async () => {
    await prisma.transaction.createMany({
      data: [
        leg(savingsAccountId, '-13700', '2026-07-15T00:00:00Z', 'test-out-13700'),
        leg(currentAccountId, '13700', '2026-07-15T00:00:00Z', 'test-in-13700'),
      ],
    });

    await matchPendingTransfers();
    const second = await matchPendingTransfers();

    expect(second.matched).toBe(0);
    await expect(prisma.transfer.count()).resolves.toBe(1);
  });

  it('leaves an unmatched leg flagged but unlinked', async () => {
    await prisma.transaction.create({ data: leg(savingsAccountId, '-500', '2026-07-20T00:00:00Z', 'test-lone') });

    const result = await matchPendingTransfers();

    expect(result.matched).toBe(0);
    expect(result.ambiguous).toBe(0);

    const row = await prisma.transaction.findFirstOrThrow({ where: { externalId: 'test-lone' } });
    expect(row.transferId).toBeNull();
    expect(row.kind).toBe('INTERNAL_TRANSFER');
  });

  it('promotes a pending broker leg once a bank counterpart is proven', async () => {
    await prisma.transaction.createMany({
      data: [
        leg(savingsAccountId, '-2000', '2026-07-20T00:00:00Z', 'test-bank-to-broker'),
        { ...leg(currentAccountId, '2000', '2026-07-20T00:00:00Z', 'test-broker-deposit'), kind: 'PENDING_TRANSFER' },
      ],
    });

    const result = await matchPendingTransfers();

    expect(result.matched).toBe(1);
    const broker = await prisma.transaction.findFirstOrThrow({ where: { externalId: 'test-broker-deposit' } });
    expect(broker.kind).toBe('INTERNAL_TRANSFER');
    expect(broker.transferId).not.toBeNull();
  });

  it('does not touch a shared NORMAL transaction even if the amounts would cancel', async () => {
    await prisma.transaction.createMany({
      data: [
        { ...leg(savingsAccountId, '-1000', '2026-07-10T00:00:00Z', 'test-normal-out'), kind: 'NORMAL', isShared: true },
        leg(currentAccountId, '1000', '2026-07-10T00:00:00Z', 'test-normal-in'),
      ],
    });

    const result = await matchPendingTransfers();

    expect(result.matched).toBe(0);

    const normalRow = await prisma.transaction.findFirstOrThrow({ where: { externalId: 'test-normal-out' } });
    expect(normalRow.transferId).toBeNull();
    expect(normalRow.kind).toBe('NORMAL');
  });

  it('re-flags NORMAL rows whose stored counterparty is now a known own account', async () => {
    await prisma.transaction.createMany({
      data: [
        { ...leg(currentAccountId, '-14907.2', '2026-09-14T00:00:00Z', 'test-reflag-out'), kind: 'NORMAL', rawData: { 'Číslo protiúčtu': '990000002/0600' } },
        { ...leg(savingsAccountId, '14907.2', '2026-09-14T00:00:00Z', 'test-reflag-in'), kind: 'NORMAL', rawData: { middle: '0 card' } },
      ],
    });

    const result = await matchPendingTransfers();

    expect(result.matched).toBe(1);
    const rows = await prisma.transaction.findMany({ where: { externalId: { in: ['test-reflag-out', 'test-reflag-in'] } } });
    expect(rows.every((row) => row.kind === 'INTERNAL_TRANSFER' && row.transferId !== null)).toBe(true);
  });

  it('frees the survivor of a transfer whose other leg was deleted, so it pairs again', async () => {
    await prisma.transaction.createMany({
      data: [
        leg(currentAccountId, '-13383.86', '2026-09-01T00:00:00Z', 'test-orphan-out'),
        leg(savingsAccountId, '13383.86', '2026-09-01T00:00:00Z', 'test-orphan-dup'),
      ],
    });
    await matchPendingTransfers();
    await prisma.transaction.deleteMany({ where: { externalId: 'test-orphan-dup' } });
    await prisma.transaction.create({
      data: { ...leg(savingsAccountId, '13383.86', '2026-09-01T00:00:00Z', 'test-orphan-in'), kind: 'NORMAL', merchant: 'PŘIJATÁ SPLÁTKA' },
    });

    const result = await matchPendingTransfers();

    expect(result.matched).toBe(1);
    const legs = await prisma.transaction.findMany({ where: { externalId: { in: ['test-orphan-out', 'test-orphan-in'] } } });
    expect(new Set(legs.map((row) => row.transferId)).size).toBe(1);
    expect(legs[0]?.transferId).not.toBeNull();
  });
});

describe('matchPendingTransfers on shared collection accounts', () => {
  const ids = { main: '', portfolio: '', housing: '', pension: '' };

  beforeEach(async () => {
    const main = await prisma.account.create({ data: { name: 'VS test main', type: 'CHECKING', provider: 'MANUAL', externalId: 'vs-test-main' } });
    const portfolio = await prisma.account.create({
      data: { name: 'VS test portfolio', type: 'INVESTMENT', provider: 'MANUAL', paymentAccount: '76788295/2010', paymentReferences: ['21169680'] },
    });
    const housing = await prisma.account.create({
      data: { name: 'VS test housing', type: 'SAVINGS', provider: 'MANUAL', paymentAccount: '76788295/2010', paymentReferences: ['21333802'] },
    });
    const pension = await prisma.account.create({
      data: { name: 'VS test pension', type: 'INVESTMENT', provider: 'MANUAL', externalId: 'vs-test-5005004433/0800', paymentAccount: '5005004433/0800', paymentReferences: ['0246065338'] },
    });
    // The portfolio has statements of its own; the other two do not.
    await prisma.importBatch.create({ data: { provider: 'MANUAL', accountId: portfolio.id, filename: 'vs-test.csv', fileHash: `vs-test-${portfolio.id}`, status: 'COMPLETED' } });
    Object.assign(ids, { main: main.id, portfolio: portfolio.id, housing: housing.id, pension: pension.id });
  });

  afterEach(async () => {
    const accountIds = Object.values(ids);
    await prisma.transaction.deleteMany({ where: { accountId: { in: accountIds } } });
    await prisma.transfer.deleteMany({ where: { OR: [{ legs: { none: {} } }, { counterpartAccountId: { in: accountIds } }] } });
    await prisma.account.deleteMany({ where: { id: { in: accountIds } } });
  });

  /** A Moneta payment from the main account, as imported: an ordinary row carrying the counterparty and symbol. */
  function payment(ref: string, amount: string, counterAccount: string, variableSymbol: string, date = '2026-11-10T00:00:00Z') {
    return {
      ...leg(ids.main, amount, date, ref),
      kind: 'NORMAL' as const,
      merchant: 'OKAMŽITÁ ÚHRADA',
      rawData: { 'Číslo protiúčtu': counterAccount, 'Variabilní Symbol': variableSymbol },
    };
  }

  async function stateOf(ref: string) {
    return prisma.transaction.findFirstOrThrow({
      where: { externalId: ref },
      select: { kind: true, transferId: true, transfer: { select: { counterpartAccountId: true, legs: { select: { accountId: true } } } } },
    });
  }

  it('books a payment to the housing reserve as a one-sided transfer to it', async () => {
    await prisma.transaction.create({ data: payment('vs-housing', '-4000', '76788295/2010', '21333802') });

    const result = await matchPendingTransfers();
    const row = await stateOf('vs-housing');

    expect(result.oneSided).toBeGreaterThanOrEqual(1);
    expect(row.kind).toBe('INTERNAL_TRANSFER');
    expect(row.transfer?.counterpartAccountId).toBe(ids.housing);

    // A one-sided transfer is complete; the next run must not release it as an orphan.
    await matchPendingTransfers();
    expect((await stateOf('vs-housing')).transfer?.counterpartAccountId).toBe(ids.housing);
  });

  it('pairs a payment to the first portfolio only with that portfolio', async () => {
    await prisma.transaction.createMany({
      data: [
        payment('vs-portfolio', '-4000', '76788295/2010', '21169680'),
        payment('vs-housing-same-amount', '-4000', '76788295/2010', '21333802'),
        { ...leg(ids.portfolio, '4000', '2026-11-10T00:00:00Z', 'vs-portfolio-deposit'), kind: 'PENDING_TRANSFER' as const },
      ],
    });

    await matchPendingTransfers();

    const portfolioPayment = await stateOf('vs-portfolio');
    expect(portfolioPayment.transfer?.legs.map((row) => row.accountId).sort()).toEqual([ids.main, ids.portfolio].sort());
    expect((await stateOf('vs-housing-same-amount')).transfer?.counterpartAccountId).toBe(ids.housing);
  });

  it('books a pension contribution by its contract number', async () => {
    await prisma.transaction.create({ data: payment('vs-pension', '-1700', '5005004433/0800', '0246065338') });

    await matchPendingTransfers();

    expect((await stateOf('vs-pension')).transfer?.counterpartAccountId).toBe(ids.pension);
  });

  it('leaves a payment with an unknown symbol for a person', async () => {
    await prisma.transaction.create({ data: payment('vs-unknown', '-500', '76788295/2010', '99999999') });

    await matchPendingTransfers();
    const row = await stateOf('vs-unknown');

    expect(row.kind).toBe('PENDING_TRANSFER');
    expect(row.transferId).toBeNull();
  });

  it('places an e-mail row by the symbol in its text', async () => {
    await prisma.transaction.create({
      data: {
        ...leg(ids.main, '-4000', '2026-12-01T00:00:00Z', 'vs-email'),
        kind: 'NORMAL',
        source: 'API',
        merchant: 'TRVALÝ PŘÍK.K ÚHRADĚ, 26158785, VS: 21333802',
        rawData: { merchant: 'TRVALÝ PŘÍK.K ÚHRADĚ, 26158785, VS: 21333802', counterAccount: null },
      },
    });

    await matchPendingTransfers();

    expect((await stateOf('vs-email')).transfer?.counterpartAccountId).toBe(ids.housing);
  });

  it('gives a one-sided transfer its second leg once the other account records it', async () => {
    await prisma.transaction.create({ data: payment('vs-later', '-4000', '76788295/2010', '21333802') });
    await matchPendingTransfers();
    expect((await stateOf('vs-later')).transfer?.counterpartAccountId).toBe(ids.housing);

    await prisma.transaction.create({ data: { ...leg(ids.housing, '4000', '2026-11-12T00:00:00Z', 'vs-later-in'), kind: 'NORMAL' } });
    await matchPendingTransfers();

    const row = await stateOf('vs-later');
    expect(row.transfer?.counterpartAccountId).toBeNull();
    expect(row.transfer?.legs.map((item) => item.accountId).sort()).toEqual([ids.main, ids.housing].sort());
    expect((await stateOf('vs-later-in')).kind).toBe('INTERNAL_TRANSFER');
  });

  it('never offers a card purchase as the other side of a deposit', async () => {
    const card = await prisma.account.create({ data: { name: 'VS test card', type: 'CREDIT', provider: 'MANUAL' } });
    try {
      await prisma.transaction.createMany({
        data: [
          { ...leg(ids.portfolio, '1000', '2026-11-12T00:00:00Z', 'vs-deposit'), kind: 'PENDING_TRANSFER' as const },
          { ...leg(card.id, '-1000', '2026-11-15T00:00:00Z', 'vs-fuel'), kind: 'NORMAL' as const, merchant: 'Orlen Litvinov CZ' },
        ],
      });

      await matchPendingTransfers();

      expect((await stateOf('vs-deposit')).transferId).toBeNull();
      expect((await stateOf('vs-fuel')).kind).toBe('NORMAL');
    } finally {
      await prisma.transaction.deleteMany({ where: { accountId: card.id } });
      await prisma.account.delete({ where: { id: card.id } });
    }
  });

  it('re-routes history when a symbol moves to another account', async () => {
    await prisma.transaction.create({ data: payment('vs-moved', '-4000', '76788295/2010', '21333802') });
    await matchPendingTransfers();
    expect((await stateOf('vs-moved')).transfer?.counterpartAccountId).toBe(ids.housing);

    await prisma.account.update({ where: { id: ids.housing }, data: { paymentReferences: ['11111111'] } });
    await prisma.account.update({ where: { id: ids.pension }, data: { paymentAccount: '76788295/2010', paymentReferences: ['0246065338', '21333802'] } });
    await matchPendingTransfers();

    expect((await stateOf('vs-moved')).transfer?.counterpartAccountId).toBe(ids.pension);
  });
});
