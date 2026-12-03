'use client';

import { ArrowsClockwise, ChartBarHorizontal, TrendDown, TrendUp, WarningCircle } from '@phosphor-icons/react';
import { useState } from 'react';

import { LocalTimestamp, SnapshotFreshness } from '@/components/charts/local-timestamp';
import { PortfolioChart, type PortfolioPosition } from '@/components/charts/portfolio-chart';
import { PortfolioHistoryChart, type PortfolioHistoryPoint, type PortfolioInstrument } from '@/components/charts/portfolio-history-chart';
import { RefreshPortfolioButton } from '@/components/charts/refresh-portfolio-button';
import { ManualValueForm, OpeningDepositEditor } from '@/components/portfolio/manual-account-forms';
import { PortfolioOverview, type OverviewAccount, type OverviewPoint } from '@/components/portfolio/portfolio-overview';
import { Metric } from '@/components/ui/metric';
import { MoneyValue } from '@/components/ui/money-value';
import { PageHeader, SectionHeader } from '@/components/ui/page-container';
import { StatusNotice } from '@/components/ui/status';

export interface PortfolioAccountView {
  id: string;
  name: string;
  currency: string;
  /** LIVE: Trading 212, read from its API. MANUAL: valued by hand from the provider's app. */
  mode: 'LIVE' | 'MANUAL';
  openingDeposit: string | null;
  latest: {
    balance: number;
    balanceCzk: number | null;
    /** MANUAL: value minus deposits. LIVE: the provider's unrealized result. */
    result: number | null;
    /** MANUAL: net deposits. LIVE: purchase cost of open positions. */
    basis: number | null;
    investedValue: number | null;
    cashBalance: number | null;
    capturedAt: string;
    updatedAt: string;
  } | null;
  positions: PortfolioPosition[];
  instruments: PortfolioInstrument[];
  history: PortfolioHistoryPoint[];
  integrityIssues: string[];
}

export interface PortfolioSummaryView {
  totalCzk: number;
  totalPnlCzk: number | null;
  pnlMissing: string[];
  accounts: OverviewAccount[];
  history: OverviewPoint[];
}

/** The tab with every account at once; the default. */
export const OVERVIEW_TAB = 'overview';

const PERCENT = new Intl.NumberFormat('cs-CZ', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const QUANTITY = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 4 });

function money(currency: string, precise = false): Intl.NumberFormat {
  return new Intl.NumberFormat('cs-CZ', { style: 'currency', currency, minimumFractionDigits: precise ? 2 : 0, maximumFractionDigits: precise ? 2 : 0 });
}

function signed(value: number, format: Intl.NumberFormat): string {
  return `${value > 0 ? '+' : ''}${format.format(value)}`;
}

/**
 * The overview first, then every portfolio account, one tab each, all laid
 * out alike: value and result, two supporting figures, history, then how the
 * value gets into Orbit. All accounts arrive with the page, so switching is
 * instant and only the URL is updated; nothing is fetched again.
 */
export function PortfolioView({
  accounts,
  initialTab,
  summary,
}: {
  accounts: PortfolioAccountView[];
  initialTab: string;
  summary: PortfolioSummaryView | null;
}): React.JSX.Element {
  const overviewAvailable = summary !== null && accounts.length > 1;
  const [tab, setTab] = useState(initialTab === OVERVIEW_TAB && !overviewAvailable ? (accounts[0]?.id ?? '') : initialTab);
  const selected = tab === OVERVIEW_TAB ? null : (accounts.find((account) => account.id === tab) ?? accounts[0] ?? null);
  const showOverview = overviewAvailable && selected === null;

  const select = (id: string): void => {
    setTab(id);
    const url = new URL(window.location.href);
    if (id === OVERVIEW_TAB) url.searchParams.delete('account');
    else url.searchParams.set('account', id);
    window.history.replaceState(window.history.state, '', url);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const tabs = [...(overviewAvailable ? [{ id: OVERVIEW_TAB, name: 'Přehled' }] : []), ...accounts.map((account) => ({ id: account.id, name: account.name }))];
  const activeId = showOverview ? OVERVIEW_TAB : selected?.id;

  return (
    <>
      <PageHeader
        title="Portfolio"
        description={
          showOverview ? (
            `${accounts.length} účtů napříč platformami`
          ) : selected?.latest ? (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                {selected.name} · aktualizováno <LocalTimestamp iso={selected.latest.updatedAt} />
              </span>
              <SnapshotFreshness iso={selected.latest.updatedAt} />
            </span>
          ) : (
            `${selected?.name ?? ''} · zatím bez hodnoty`
          )
        }
      />

      {tabs.length > 1 ? (
        <div role="tablist" aria-label="Portfolio" className="flex max-w-full gap-1 overflow-x-auto rounded-xl border border-line bg-surface-subtle p-1">
          {tabs.map((item) => {
            const active = item.id === activeId;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls="portfolio-panel"
                onClick={() => select(item.id)}
                className={`min-h-9 shrink-0 rounded-lg px-3 py-2 text-xs font-semibold transition-[background-color,color,box-shadow] duration-200 ease-out ${
                  active ? 'bg-[var(--surface-raised)] text-ink shadow-sm' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {item.name}
              </button>
            );
          })}
        </div>
      ) : null}

      {showOverview && summary ? (
        <div id="portfolio-panel" role="tabpanel" key={OVERVIEW_TAB} className="portfolio-panel">
          <PortfolioOverview
            accounts={summary.accounts}
            history={summary.history}
            totalCzk={summary.totalCzk}
            totalPnlCzk={summary.totalPnlCzk}
            pnlMissing={summary.pnlMissing}
            onOpen={select}
          />
        </div>
      ) : selected ? (
        <div id="portfolio-panel" role="tabpanel" key={selected.id} className="portfolio-panel">
          <AccountPanel account={selected} />
        </div>
      ) : null}
    </>
  );
}

function AccountPanel({ account }: { account: PortfolioAccountView }): React.JSX.Element {
  const { latest, currency } = account;
  const format = money(currency);
  const precise = money(currency, true);
  const manual = account.mode === 'MANUAL';
  const result = latest?.result ?? null;
  const tone = result === null ? 'default' : result < 0 ? 'critical' : result > 0 ? 'positive' : 'default';
  const percent = result !== null && latest?.basis ? (result / latest.basis) * 100 : null;
  const sortedPositions = [...account.positions].sort((a, b) => b.value - a.value);

  return (
    <div className="flex flex-col gap-6">
      {!manual && account.integrityIssues.length > 0 ? (
        <StatusNotice tone="danger" title="Uložený snímek má porušenou integritu">
          <span className="inline-flex items-start gap-2">
            <WarningCircle aria-hidden className="mt-0.5 shrink-0 text-critical" size={18} />
            Poskytovatel uložil neplatný {account.integrityIssues.join(' a ')}. Základní hodnoty pocházejí z databáze, podrobnosti nepovažujte za spolehlivé.
          </span>
        </StatusNotice>
      ) : null}

      <section aria-label="Souhrn účtu" className="grid gap-3 lg:grid-cols-[2fr_1fr_1fr]">
        <Metric
          label="Hodnota"
          value={latest ? format.format(latest.balance) : '—'}
          detail={
            latest === null ? (
              manual ? 'Zadejte první hodnotu z aplikace níže.' : 'Synchronizace vytvoří první snímek.'
            ) : result === null ? (
              'Výsledek spočítá Orbit, až bude znát vklady.'
            ) : (
              <span className={`inline-flex items-center gap-1 ${tone === 'critical' ? 'text-critical' : tone === 'positive' ? 'text-positive' : ''}`}>
                {result < 0 ? <TrendDown aria-hidden size={16} /> : <TrendUp aria-hidden size={16} />}
                <MoneyValue>{signed(result, precise)}</MoneyValue>
                {percent === null ? '' : ` (${PERCENT.format(percent)} %)`}
                <span className="text-ink-muted">{manual ? ' oproti vkladům' : ' zatím neprodaný zisk / ztráta'}</span>
              </span>
            )
          }
          tone={tone}
          featured
          sensitive
        />
        {manual ? (
          <>
            <Metric label="Vloženo celkem" value={latest?.basis === null || latest?.basis === undefined ? '—' : format.format(latest.basis)} detail="Vklady minus výběry" sensitive />
            <Metric
              label="Počáteční vklad"
              value={account.openingDeposit === null ? '—' : format.format(Number(account.openingDeposit))}
              detail="Před začátkem evidence"
              sensitive
            />
          </>
        ) : (
          <>
            <Metric label="Hodnota pozic" value={latest?.investedValue === null || latest?.investedValue === undefined ? '—' : format.format(latest.investedValue)} detail={latest?.basis ? <>Pořizovací cena <MoneyValue>{format.format(latest.basis)}</MoneyValue></> : 'Otevřené pozice'} sensitive />
            <Metric label="Hotovost" value={latest?.cashBalance === null || latest?.cashBalance === undefined ? '—' : format.format(latest.cashBalance)} detail="Mimo otevřené pozice" sensitive />
          </>
        )}
      </section>

      {latest && latest.balanceCzk === null ? (
        <StatusNotice tone="info" title={`Zobrazení v nativní měně ${currency}`}>
          Pro tento snímek není uložen přepočet do CZK, hodnoty zůstávají v měně účtu.
        </StatusNotice>
      ) : null}

      <section className="flex flex-col gap-4" aria-label="Vývoj hodnoty">
        <SectionHeader title="Vývoj hodnoty" description={manual ? 'Z hodnot zadaných z aplikace.' : 'Ze snímků uložených při synchronizaci.'} />
        {account.history.length > 0 ? (
          <PortfolioHistoryChart data={account.history} instruments={account.instruments} currency={currency} />
        ) : (
          <div className="surface flex min-h-40 items-center justify-center p-6 text-sm text-ink-muted">Zatím žádná historie.</div>
        )}
      </section>

      <section className="flex flex-col gap-4" aria-label={manual ? 'Hodnota a vklady' : 'Synchronizace'}>
        <SectionHeader
          title={manual ? 'Hodnota a vklady' : 'Synchronizace'}
          description={manual ? 'Účet nemá API. Hodnotu opište z aplikace; výsledek je hodnota minus vklady.' : 'Trading 212 se načítá přes API.'}
          action={manual ? null : <ArrowsClockwise aria-hidden className="text-ink-muted" size={24} />}
        />
        <div className="surface flex flex-col gap-5 p-4 sm:p-5">
          {manual ? (
            <>
              <ManualValueForm accountId={account.id} currency={currency} />
              <div className="border-t border-line pt-5">
                <OpeningDepositEditor key={account.openingDeposit ?? 'none'} accountId={account.id} currency={currency} openingDeposit={account.openingDeposit} />
              </div>
            </>
          ) : (
            <div className="sm:max-w-xs">
              <RefreshPortfolioButton capturedAt={latest?.capturedAt} />
            </div>
          )}
        </div>
      </section>

      {!manual && sortedPositions.length > 0 ? (
        <>
          <section className="flex flex-col gap-4" aria-label="Rozložení portfolia">
            <SectionHeader
              title="Rozložení portfolia"
              description="Podíl jednotlivých otevřených pozic na jejich celkové hodnotě."
              action={<ChartBarHorizontal aria-hidden className="text-ink-muted" size={24} />}
            />
            <PortfolioChart positions={account.positions} currency={currency} />
          </section>

          <section className="flex flex-col gap-4" aria-label="Otevřené pozice">
            <SectionHeader title="Otevřené pozice" description={`${sortedPositions.length} pozic · hodnoty v ${currency}`} />
            <div className="surface hidden overflow-x-auto md:block">
              <table className="w-full min-w-[42rem] text-left text-sm">
                <caption className="sr-only">Otevřené investiční pozice v měně {currency}</caption>
                <thead className="border-b border-line bg-surface-subtle text-xs font-medium uppercase tracking-wide text-ink-muted">
                  <tr>
                    <th scope="col" className="px-4 py-3">Instrument</th>
                    <th scope="col" className="px-4 py-3 text-right">Množství</th>
                    <th scope="col" className="px-4 py-3 text-right">Hodnota</th>
                    <th scope="col" className="px-4 py-3 text-right">Nerealizovaný výsledek</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {sortedPositions.map((position) => (
                    <tr key={position.id}>
                      <th scope="row" className="px-4 py-3 font-semibold">
                        {position.ticker}
                        <span className="mt-0.5 block font-normal text-ink-muted">{position.name}</span>
                      </th>
                      <td className="tabular px-4 py-3 text-right">{QUANTITY.format(position.quantity)}</td>
                      <td className="tabular px-4 py-3 text-right font-medium">
                        <MoneyValue>{format.format(position.value)}</MoneyValue>
                      </td>
                      <td className={`tabular px-4 py-3 text-right font-medium ${position.unrealizedProfitLoss < 0 ? 'text-critical' : position.unrealizedProfitLoss > 0 ? 'text-positive' : ''}`}>
                        <MoneyValue>{precise.format(position.unrealizedProfitLoss)}</MoneyValue>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="grid gap-3 md:hidden" aria-label="Otevřené investiční pozice">
              {sortedPositions.map((position) => (
                <li key={position.id} className="surface min-w-0 p-4">
                  <div className="grid min-w-0 gap-2 xs:grid-cols-[minmax(0,1fr)_auto]">
                    <div className="min-w-0">
                      <p className="font-semibold">{position.ticker}</p>
                      <p className="break-words text-sm text-ink-muted" title={position.name}>{position.name}</p>
                    </div>
                    <p className="money-value font-semibold xs:text-right">
                      <MoneyValue>{format.format(position.value)}</MoneyValue>
                    </p>
                  </div>
                  <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-line pt-3 text-sm">
                    <div>
                      <dt className="text-xs text-ink-muted">Množství</dt>
                      <dd className="tabular mt-1">{QUANTITY.format(position.quantity)}</dd>
                    </div>
                    <div className="text-right">
                      <dt className="text-xs text-ink-muted">Zisk / ztráta</dt>
                      <dd className={`tabular mt-1 font-medium ${position.unrealizedProfitLoss < 0 ? 'text-critical' : position.unrealizedProfitLoss > 0 ? 'text-positive' : ''}`}>
                        <MoneyValue>{precise.format(position.unrealizedProfitLoss)}</MoneyValue>
                      </dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : null}
    </div>
  );
}
