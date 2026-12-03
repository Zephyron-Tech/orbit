/**
 * Integration test for recurring-payment suggestions: the scan finds a series,
 * accepting it starts tracking, dismissing it keeps it from coming back.
 * Requires a running database; part of `test:integration`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { signAccessToken } from '@orbit-api/lib/auth/jwt';
import { prisma } from '@orbit-api/lib/db/prisma';
import { scanRecurringSuggestions } from '@orbit-api/lib/finance/recurring-suggestions-service';

import { recurringSuggestions } from './recurring-suggestions';

const NOW = new Date('2026-12-03T00:00:00.000Z');
let accountId = '';
let userId = '';
let authHeader = '';

async function payment(date: string, merchant: string, amount: string, key: string) {
  return prisma.transaction.create({
    data: { accountId, date: new Date(`${date}T00:00:00.000Z`), amount, amountCzk: amount, currency: 'CZK', merchant, kind: 'NORMAL', idempotencyKey: `recurring-test:${key}` },
  });
}

async function post(path: string, body?: unknown): Promise<Response> {
  return recurringSuggestions.request(path, {
    method: 'POST',
    headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function pendingFor(merchantKey: string) {
  return prisma.recurringSuggestion.findFirst({ where: { accountId, merchantKey } });
}

beforeAll(async () => {
  accountId = (await prisma.account.create({ data: { name: 'Recurring suggestion test', type: 'CHECKING', provider: 'MONETA', currency: 'CZK' } })).id;
  const user = await prisma.user.create({ data: { email: 'recurring-suggestion-test@example.com', passwordHash: 'unused', role: 'OWNER' } });
  userId = user.id;
  authHeader = `Bearer ${await signAccessToken(user)}`;

  await payment('2026-10-12', 'NETFLIX.COM', '-259.00', 'n1');
  await payment('2026-11-12', 'NETFLIX.COM', '-259.00', 'n2');
  await payment('2026-10-05', 'GYM PLZEN', '-890.00', 'g1');
  await payment('2026-11-05', 'GYM PLZEN', '-890.00', 'g2');
});

afterAll(async () => {
  const expenses = await prisma.recurringExpense.findMany({ where: { paymentAccountId: accountId }, select: { id: true } });
  await prisma.transaction.deleteMany({ where: { accountId } });
  await prisma.recurringExpenseAlias.deleteMany({ where: { accountId } });
  await prisma.recurringExpense.deleteMany({ where: { id: { in: expenses.map((expense) => expense.id) } } });
  await prisma.account.delete({ where: { id: accountId } });
  await prisma.user.delete({ where: { id: userId } });
  await prisma.$disconnect();
});

describe('recurring suggestions', () => {
  it('offers each repeating payment once', async () => {
    const first = await scanRecurringSuggestions(NOW);
    expect(first.created.map((item) => item.label).sort()).toEqual(expect.arrayContaining(['Gym Plzen', 'Netflix.com']));

    const second = await scanRecurringSuggestions(NOW);
    expect(second.created.filter((item) => item.label === 'Netflix.com')).toEqual([]);
  });

  it('accepting starts tracking the payment as a fixed expense', async () => {
    const suggestion = await pendingFor('NETFLIX COM');
    expect(suggestion).toMatchObject({ status: 'PENDING', dueDay: 12 });

    const response = await post(`/${suggestion?.id}/accept`, { name: 'Netflix', amount: '259', dueDay: 12, categoryId: null });
    expect(response.status).toBe(200);

    const expense = await prisma.recurringExpense.findFirst({ where: { paymentAccountId: accountId, name: 'Netflix' }, include: { _count: { select: { transactions: true } } } });
    expect(expense?.expectedAmount.toFixed(0)).toBe('259');
    expect(expense?._count.transactions).toBe(2);
    expect((await pendingFor('NETFLIX COM'))?.status).toBe('ACCEPTED');

    // Next month's payment is now tracked, so the scan has nothing new to offer.
    await payment('2026-12-12', 'NETFLIX.COM', '-259.00', 'n3');
    const later = await scanRecurringSuggestions(new Date('2026-12-14T00:00:00.000Z'));
    expect(later.created.filter((item) => item.label === 'Netflix.com')).toEqual([]);
  });

  it('a dismissed payment is never offered again', async () => {
    const suggestion = await pendingFor('GYM PLZEN');
    expect((await post(`/${suggestion?.id}/dismiss`)).status).toBe(200);
    expect((await post(`/${suggestion?.id}/dismiss`)).status).toBe(404);

    await payment('2026-12-05', 'GYM PLZEN', '-890.00', 'g3');
    const later = await scanRecurringSuggestions(new Date('2026-12-14T00:00:00.000Z'));
    expect(later.created.filter((item) => item.label === 'Gym Plzen')).toEqual([]);
    expect((await pendingFor('GYM PLZEN'))?.status).toBe('DISMISSED');
  });

  it('rejects a bad amount', async () => {
    await payment('2026-10-20', 'SPOTIFY', '-169.00', 's1');
    await payment('2026-11-20', 'SPOTIFY', '-169.00', 's2');
    await scanRecurringSuggestions(NOW);
    const suggestion = await pendingFor('SPOTIFY');
    const response = await post(`/${suggestion?.id}/accept`, { name: 'Spotify', amount: '-5', dueDay: 20, categoryId: null });
    expect(response.status).toBe(400);
  });
});
