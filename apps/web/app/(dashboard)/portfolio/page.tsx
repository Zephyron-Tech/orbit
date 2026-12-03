import { GearSix } from '@phosphor-icons/react/dist/ssr';
import { headers } from 'next/headers';
import Link from 'next/link';

import type { PortfolioPosition } from '@/components/charts/portfolio-chart';
import type { PortfolioHistoryPoint } from '@/components/charts/portfolio-history-chart';
import { OVERVIEW_TAB, PortfolioView, type PortfolioAccountView } from '@/components/portfolio/portfolio-view';
import { PageHeader, PageShell } from '@/components/ui/page-container';
import { StatusNotice } from '@/components/ui/status';
import { apiBaseUrl } from '@/lib/api-client';
import { accountSummarySchema, positionsSchema } from '@/lib/providers/trading212/schemas';

interface ApiSnapshot {
  accountName: string;
  currency: string;
  rawData: unknown;
  balance: string;
  balanceCzk: string | null;
  investedValue: string | null;
  unrealizedPnl: string | null;
  netDeposits?: string | null;
  cashBalance: string | null;
  capturedAt: string;
  updatedAt: string;
}

interface ApiPortfolio {
  accounts: { id: string; name: string; provider: string; currency: string; mode: 'LIVE' | 'MANUAL'; openingDeposit: string | null; netDeposits: string | null }[];
  selectedAccountId: string | null;
  summary: {
    totalCzk: string;
    totalPnlCzk: string | null;
    pnlMissing: string[];
    accounts: { accountId: string; name: string; mode: 'LIVE' | 'MANUAL'; valueCzk: string | null; pnlCzk: string | null; asOf: string | null }[];
  } | null;
  history?: { day: string; valueCzk: string; depositedCzk: string }[];
  snapshots: ApiSnapshot[];
}

export const dynamic = 'force-dynamic';

interface ParsedSnapshot {
  positions: PortfolioPosition[];
  totalCost: number | null;
  integrityIssues: string[];
}

/** Render stored provider data so page figures always match the recorded snapshot. */
function parseSnapshot(rawData: unknown): ParsedSnapshot {
  const record = typeof rawData === 'object' && rawData !== null && !Array.isArray(rawData) ? (rawData as Record<string, unknown>) : {};
  const positions = positionsSchema.safeParse(record.positions);
  const summary = accountSummarySchema.safeParse(record.summary);
  const integrityIssues: string[] = [];

  if (!positions.success) integrityIssues.push('seznam pozic');
  if (!summary.success) integrityIssues.push('souhrn účtu');

  return {
    positions: positions.success
      ? positions.data.map((position) => ({
          id: position.instrument.isin ?? position.instrument.ticker,
          ticker: position.instrument.ticker,
          name: position.instrument.name ?? position.instrument.ticker,
          value: position.walletImpact.currentValue,
          unrealizedProfitLoss: position.walletImpact.unrealizedProfitLoss,
          quantity: position.quantity,
        }))
      : [],
    totalCost: summary.success ? summary.data.investments.totalCost : null,
    integrityIssues,
  };
}

const toNumber = (value: string | null | undefined): number | null => (value === null || value === undefined ? null : Number(value));

function toView(account: ApiPortfolio['accounts'][number], snapshots: ApiSnapshot[]): PortfolioAccountView {
  const latest = snapshots.at(-1);
  const manual = account.mode === 'MANUAL';
  const currency = (latest?.currency ?? account.currency).trim().toUpperCase();
  const parsed = !manual && latest ? parseSnapshot(latest.rawData) : { positions: [], totalCost: null, integrityIssues: [] };
  const sameCurrency = snapshots.filter((item) => item.currency.trim().toUpperCase() === currency);
  const history: PortfolioHistoryPoint[] = sameCurrency.map((item) => {
    const positions = manual ? null : parseSnapshot(item.rawData);
    return {
      capturedAt: item.capturedAt,
      total: Number(item.balance),
      pnl: toNumber(item.unrealizedPnl),
      positions: !positions || positions.integrityIssues.includes('seznam pozic') ? {} : Object.fromEntries(positions.positions.map((position) => [position.id, position.value])),
    };
  });
  const unrealized = toNumber(latest?.unrealizedPnl);
  const invested = toNumber(latest?.investedValue);

  return {
    id: account.id,
    name: account.name,
    currency,
    mode: account.mode,
    openingDeposit: account.openingDeposit,
    latest: latest
      ? {
          balance: Number(latest.balance),
          balanceCzk: toNumber(latest.balanceCzk),
          result: unrealized,
          basis: manual
            ? (toNumber(latest.netDeposits) ?? (unrealized === null ? null : Number(latest.balance) - unrealized))
            : (parsed.totalCost ?? (invested !== null && unrealized !== null ? invested - unrealized : null)),
          investedValue: invested,
          cashBalance: toNumber(latest.cashBalance),
          capturedAt: latest.capturedAt,
          updatedAt: latest.updatedAt,
        }
      : null,
    positions: parsed.positions,
    instruments: [...parsed.positions].sort((a, b) => b.value - a.value).map((position) => ({ id: position.id, ticker: position.ticker, name: position.name })),
    history,
    integrityIssues: parsed.integrityIssues,
  };
}

export default async function PortfolioPage({ searchParams }: { searchParams: Promise<{ account?: string }> }): Promise<React.JSX.Element> {
  const params = await searchParams;
  const cookieHeader = (await headers()).get('cookie') ?? undefined;
  const load = async (accountId?: string): Promise<ApiPortfolio> => {
    const query = accountId ? `?accountId=${encodeURIComponent(accountId)}` : '';
    const response = await fetch(`${apiBaseUrl()}/portfolio${query}`, { cache: 'no-store', headers: cookieHeader ? { cookie: cookieHeader } : {} });
    return (await response.json()) as ApiPortfolio;
  };

  const first = await load(params.account);
  if (first.accounts.length === 0 || !first.selectedAccountId) {
    return (
      <PageShell width="narrow">
        <PageHeader title="Portfolio" description="Investiční účty a jejich vývoj." />
        <StatusNotice
          tone="info"
          title="Začněte nastavením investičního účtu"
          actions={
            <Link href="/accounts" className="ui-button ui-button-primary">
              <GearSix aria-hidden size={18} />
              Nastavit účty
            </Link>
          }
        >
          V nastavení přidejte investiční účet: Trading 212 se načítá přes API, ostatním zadáváte hodnotu z aplikace.
        </StatusNotice>
      </PageShell>
    );
  }

  // Every account is loaded up front, so the tabs switch without a round trip.
  const others = await Promise.all(first.accounts.filter((account) => account.id !== first.selectedAccountId).map((account) => load(account.id)));
  const snapshotsById = new Map([[first.selectedAccountId, first.snapshots], ...others.map((item) => [item.selectedAccountId ?? '', item.snapshots] as const)]);
  const views = first.accounts.map((account) => toView(account, snapshotsById.get(account.id) ?? []));

  return (
    <PageShell>
      <PortfolioView
        accounts={views}
        initialTab={params.account && first.accounts.some((account) => account.id === params.account) ? params.account : OVERVIEW_TAB}
        summary={
          first.summary
            ? {
                totalCzk: Number(first.summary.totalCzk),
                totalPnlCzk: toNumber(first.summary.totalPnlCzk),
                pnlMissing: first.summary.pnlMissing,
                accounts: first.summary.accounts.map((account) => ({ ...account, valueCzk: toNumber(account.valueCzk), pnlCzk: toNumber(account.pnlCzk) })),
                history: (first.history ?? []).map((point) => ({ day: point.day, valueCzk: Number(point.valueCzk), depositedCzk: Number(point.depositedCzk) })),
              }
            : null
        }
      />
    </PageShell>
  );
}
