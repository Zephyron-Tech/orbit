import { Hono } from 'hono';
import { z } from 'zod';

import { prisma } from '@orbit-api/lib/db/prisma';
import { calculateInvestmentResult } from '@orbit-api/lib/finance/investment-result';
import { endOfDayUtc } from '@orbit-api/lib/finance/net-worth';
import { Prisma } from '@orbit-api/lib/generated/prisma/client';
import { lookupFxRate } from '@orbit-api/lib/providers/fx/rate-lookup';
import { rebuildMonthlyNetWorth } from '@orbit-api/lib/finance/monthly-net-worth-service';
import { matchPendingTransfers } from '@orbit-api/lib/import/transfer-sync';
import { syncTrading212Income } from '@orbit-api/lib/providers/trading212/income-sync';
import { syncTrading212, Trading212SyncError } from '@orbit-api/lib/providers/trading212/sync';
import { getEnv } from '@orbit-api/lib/validation/env';
import type { AuthEnv } from '@orbit-api/middleware/auth';
import { requireAuth } from '@orbit-api/middleware/auth';

export const portfolio = new Hono<AuthEnv>()
  .use('*', requireAuth)
  .get('/', async (c) => {
    const accounts = await prisma.account.findMany({
      where: { type: 'INVESTMENT', isArchived: false },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, provider: true, currency: true },
    });
    if (accounts.length === 0) return c.json({ accounts: [], selectedAccountId: null, summary: null, snapshots: [] });

    const requested = z.uuid().safeParse(c.req.query('accountId'));
    const latestSnapshot = await prisma.accountSnapshot.findFirst({
      where: { accountId: { in: accounts.map((account) => account.id) } },
      orderBy: { capturedAt: 'desc' },
      select: { accountId: true },
    });
    const selected =
      accounts.find((account) => requested.success && account.id === requested.data) ??
      accounts.find((account) => account.id === latestSnapshot?.accountId) ??
      accounts[0];

    // One latest snapshot per account, for the household-wide total. Values are
    // summed in CZK only; an account without a CZK figure is listed but not added.
    const latestPerAccount = await Promise.all(
      accounts.map((account) =>
        prisma.accountSnapshot.findFirst({
          where: { accountId: account.id },
          orderBy: { capturedAt: 'desc' },
          select: { balance: true, balanceCzk: true, capturedAt: true, unrealizedPnl: true },
        }),
      ),
    );
    // Portu reports no P/L; it is value minus what was paid in, as on its own screen.
    const portuMovements = await prisma.transaction.findMany({
      where: { accountId: { in: accounts.filter((account) => account.provider === 'PORTU').map((account) => account.id) }, kind: { not: 'SPLIT_PARENT' } },
      select: { accountId: true, date: true, amount: true, currency: true },
    });
    const pnlCzkOf = (account: (typeof accounts)[number], snapshot: (typeof latestPerAccount)[number]): Prisma.Decimal | null => {
      if (!snapshot?.balanceCzk) return null;
      const pnl =
        account.provider === 'PORTU'
          ? (() => {
              const movements = portuMovements.filter((row) => row.accountId === account.id && row.currency === account.currency);
              return movements.length > 0 ? calculateInvestmentResult(snapshot.balance, movements, snapshot.capturedAt).result : null;
            })()
          : snapshot.unrealizedPnl;
      if (pnl === null) return null;
      // P/L is in the account's currency; convert at the snapshot's own rate.
      return snapshot.balance.isZero() ? pnl : pnl.times(snapshot.balanceCzk).dividedBy(snapshot.balance);
    };
    const pnlPerAccount = accounts.map((account, index) => pnlCzkOf(account, latestPerAccount[index]));
    const summaryAccounts = accounts.map((account, index) => ({
      accountId: account.id,
      name: account.name,
      valueCzk: latestPerAccount[index]?.balanceCzk?.toString() ?? null,
      asOf: latestPerAccount[index]?.capturedAt.toISOString() ?? null,
      pnlCzk: pnlPerAccount[index]?.toFixed(2) ?? null,
    }));
    const knownPnl = pnlPerAccount.filter((pnl): pnl is Prisma.Decimal => pnl !== null);
    const totalPnlCzk = knownPnl.reduce((sum, pnl) => sum.plus(pnl), new Prisma.Decimal(0));
    const totalCzk = latestPerAccount.reduce((sum, snapshot) => sum.plus(snapshot?.balanceCzk ?? 0), new Prisma.Decimal(0));
    const summary = {
      totalCzk: totalCzk.toString(),
      totalPnlCzk: knownPnl.length > 0 ? totalPnlCzk.toFixed(2) : null,
      pnlMissing: summaryAccounts.filter((account, index) => account.valueCzk !== null && pnlPerAccount[index] === null).map((account) => account.name),
      accounts: summaryAccounts,
    };

    const base = { accounts, selectedAccountId: selected?.id ?? null, summary };
    if (!selected) return c.json({ ...base, snapshots: [] });

    const snapshots = await prisma.accountSnapshot.findMany({
      where: { accountId: selected.id },
      orderBy: { capturedAt: 'desc' },
      take: 10_000,
      include: { account: { select: { name: true } } },
    });
    snapshots.reverse();

    // A brokerage without an API has no provider-reported P/L. Judge each
    // snapshot's value against the cash paid in by then, so a deposit is not
    // shown as growth. Only meaningful while the account is kept in CZK.
    // Rows in the account's own currency only, so value and deposits are comparable.
    const movements =
      selected.provider === 'PORTU'
        ? (
            await prisma.transaction.findMany({
              where: { accountId: selected.id, kind: { not: 'SPLIT_PARENT' }, currency: selected.currency },
              select: { date: true, amount: true },
            })
          ).map((row) => ({ date: row.date, amount: row.amount }))
        : [];

    return c.json({
      ...base,
      snapshots: snapshots.map((snapshot) => {
        const derived = movements.length > 0 ? calculateInvestmentResult(snapshot.balance, movements, snapshot.capturedAt) : null;

        return {
          accountName: snapshot.account.name,
          currency: snapshot.currency,
          rawData: snapshot.rawData,
          balance: snapshot.balance.toString(),
          balanceCzk: snapshot.balanceCzk?.toString() ?? null,
          investedValue: derived ? snapshot.balance.toString() : (snapshot.investedValue?.toString() ?? null),
          unrealizedPnl: derived ? derived.result.toString() : (snapshot.unrealizedPnl?.toString() ?? null),
          cashBalance: snapshot.cashBalance?.toString() ?? null,
          capturedAt: snapshot.capturedAt.toISOString(),
          updatedAt: snapshot.updatedAt.toISOString(),
        };
      }),
    });
  })
  .post('/value', async (c) => {
    const parsed = z
      .object({
        accountId: z.uuid(),
        day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Neplatné datum'),
        value: z.string().trim().regex(/^\d{1,14}(?:[.,]\d{1,2})?$/, 'Zadejte hodnotu s nejvýše 2 desetinnými místy'),
        /** Cash paid in so far. Only for hand-kept accounts; Portu derives it from imported deposits. */
        deposited: z
          .string()
          .trim()
          .regex(/^\d{1,14}(?:[.,]\d{1,2})?$/, 'Zadejte vklady s nejvýše 2 desetinnými místy')
          .optional(),
      })
      .safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'Neplatná data' }, 400);

    const account = await prisma.account.findUnique({ where: { id: parsed.data.accountId } });
    if (!account || account.type !== 'INVESTMENT' || account.provider === 'TRADING212') {
      return c.json({ error: 'Hodnotu lze zadat jen u ručně vedeného investičního účtu; Trading 212 se načítá ze synchronizace.' }, 400);
    }

    const capturedAt = endOfDayUtc(new Date(`${parsed.data.day}T00:00:00.000Z`));
    if (Number.isNaN(capturedAt.getTime()) || capturedAt.getTime() > Date.now() + 86_400_000) {
      return c.json({ error: 'Neplatné datum' }, 400);
    }

    const balance = new Prisma.Decimal(parsed.data.value.replace(',', '.'));
    const balanceCzk =
      account.currency === 'CZK'
        ? balance
        : await lookupFxRate(capturedAt, account.currency, 'CZK')
            .then((rate) => balance.times(rate))
            .catch((error: unknown) => {
              console.error(`FX lookup failed for portfolio value ${account.id}`, error);
              return null;
            });

    // A hand-kept account has no imported deposits to judge the value against,
    // so the typed-in total deposited yields the result at entry time. Portu
    // derives it on read instead (see GET /).
    // Portu derives its deposits from imported movements; every other hand-kept account is told them.
    const deposited = account.provider !== 'PORTU' && parsed.data.deposited ? new Prisma.Decimal(parsed.data.deposited.replace(',', '.')) : null;
    const resultFields = deposited ? { investedValue: balance, unrealizedPnl: balance.minus(deposited) } : {};

    await prisma.accountSnapshot.upsert({
      where: { accountId_capturedAt: { accountId: account.id, capturedAt } },
      update: { balance, balanceCzk, source: 'MANUAL', ...resultFields },
      create: { accountId: account.id, source: 'MANUAL', capturedAt, currency: account.currency, balance, balanceCzk, ...resultFields },
    });

    void rebuildMonthlyNetWorth(new Date(Date.UTC(capturedAt.getUTCFullYear(), capturedAt.getUTCMonth(), 1)), new Date()).catch((error: unknown) =>
      console.error('Monthly net-worth rebuild failed after portfolio value entry', error),
    );

    return c.json({ ok: true });
  })
  .post('/refresh', async (c) => {
    const env = getEnv();

    if (!env.TRADING212_API_KEY_ID || !env.TRADING212_API_SECRET) {
      return c.json({ error: 'Trading 212 API klíč není nastaven' }, 422);
    }

    try {
      const result = await syncTrading212({ keyId: env.TRADING212_API_KEY_ID, secret: env.TRADING212_API_SECRET, baseUrl: env.TRADING212_API_BASE_URL });

      // Best-effort, same as after every CSV import: the caller's spinner
      // clears as soon as the portfolio numbers it's watching are done, not
      // stay stuck through income sync + transfer matching too.
      void (async () => {
        try {
          await syncTrading212Income({ keyId: env.TRADING212_API_KEY_ID, secret: env.TRADING212_API_SECRET, baseUrl: env.TRADING212_API_BASE_URL });
          await matchPendingTransfers();
        } catch (error: unknown) {
          console.error('Trading 212 income sync/transfer matching failed after portfolio sync', error);
        }

        await rebuildMonthlyNetWorth(new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)), new Date()).catch((error: unknown) =>
          console.error('Monthly net-worth rebuild failed after portfolio sync', error),
        );
      })();

      return c.json({ ok: true, capturedAt: result.capturedAt });
    } catch (error: unknown) {
      if (error instanceof Trading212SyncError) return c.json({ error: error.message }, 502);
      console.error('Manual portfolio refresh failed', error);
      return c.json({ error: 'Synchronizace selhala' }, 500);
    }
  });
