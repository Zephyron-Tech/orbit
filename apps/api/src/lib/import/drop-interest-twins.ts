import { prisma } from '@orbit-api/lib/db/prisma';

import { DAY_MS, findInterestTwins, isInterestRow, WINDOW_DAYS, type InterestRow } from './interest-twins';

/** Removes from `fresh` the interest rows the account already holds in the other shape; returns how many. */
export async function dropInterestTwins<T extends { transaction: InterestRow }>(accountId: string, fresh: T[]): Promise<number> {
  const interest = fresh.filter(({ transaction }) => isInterestRow(transaction.merchant));
  if (interest.length === 0) return 0;

  const times = interest.map(({ transaction }) => transaction.date.getTime());
  const existing = await prisma.transaction.findMany({
    where: {
      accountId,
      parentId: null,
      date: { gte: new Date(Math.min(...times) - (WINDOW_DAYS + 1) * DAY_MS), lte: new Date(Math.max(...times) + (WINDOW_DAYS + 1) * DAY_MS) },
      OR: [{ merchant: { contains: 'úrok', mode: 'insensitive' } }, { merchant: { contains: 'urok', mode: 'insensitive' } }],
    },
    select: { date: true, amount: true, merchant: true },
  });
  const skip = findInterestTwins(
    fresh.map(({ transaction }) => transaction),
    existing.map((row) => ({ date: row.date, amount: row.amount.toString(), merchant: row.merchant })),
  );
  for (const index of [...skip].sort((a, b) => b - a)) fresh.splice(index, 1);
  return skip.size;
}
