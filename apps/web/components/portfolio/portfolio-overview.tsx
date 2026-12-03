'use client';

import { CaretRight, TrendDown, TrendUp } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

import { useChartPalette } from '@/components/charts/use-chart-palette';
import { Metric } from '@/components/ui/metric';
import { MoneyValue } from '@/components/ui/money-value';
import { SectionHeader } from '@/components/ui/page-container';
import { StatusNotice } from '@/components/ui/status';
import { usePrivacyMode } from '@/lib/ui/privacy-mode';

export interface OverviewAccount {
  accountId: string;
  name: string;
  mode: 'LIVE' | 'MANUAL';
  valueCzk: number | null;
  pnlCzk: number | null;
  asOf: string | null;
}

export interface OverviewPoint {
  day: string;
  valueCzk: number;
  depositedCzk: number;
}

const CZK = new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK', maximumFractionDigits: 0 });
const PERCENT = new Intl.NumberFormat('cs-CZ', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const COMPACT = new Intl.NumberFormat('cs-CZ', { notation: 'compact', maximumFractionDigits: 1 });
const DAY_MS = 86_400_000;

/** A value typed in by hand goes stale far sooner than one the API refreshes. */
const STALE_DAYS = { LIVE: 2, MANUAL: 14 } as const;

const RANGES = [
  { label: 'Měsíc', days: 31 },
  { label: 'Půl roku', days: 183 },
  { label: 'Rok', days: 366 },
  { label: 'Vše', days: null },
] as const;

function signed(value: number): string {
  return `${value > 0 ? '+' : ''}${CZK.format(value)}`;
}

function toneOf(value: number | null): string {
  return value === null || value === 0 ? 'text-ink-muted' : value < 0 ? 'text-critical' : 'text-positive';
}

function daysSince(iso: string | null): number | null {
  return iso ? Math.floor((Date.now() - new Date(iso).getTime()) / DAY_MS) : null;
}

/**
 * The portfolio's home: everything at once. Total value and result, how the
 * whole has grown against what was paid in, and every account with its share,
 * result and how fresh its value is. An account row opens its own tab.
 */
export function PortfolioOverview({
  accounts,
  history,
  totalCzk,
  totalPnlCzk,
  pnlMissing,
  onOpen,
}: {
  accounts: OverviewAccount[];
  history: OverviewPoint[];
  totalCzk: number;
  totalPnlCzk: number | null;
  pnlMissing: string[];
  onOpen: (accountId: string) => void;
}): React.JSX.Element {
  const deposited = totalPnlCzk === null ? null : totalCzk - totalPnlCzk;
  const percent = totalPnlCzk !== null && deposited ? (totalPnlCzk / deposited) * 100 : null;
  const tone = totalPnlCzk === null || totalPnlCzk === 0 ? 'default' : totalPnlCzk < 0 ? 'critical' : 'positive';
  const sorted = [...accounts].sort((a, b) => (b.valueCzk ?? -1) - (a.valueCzk ?? -1));
  const stale = accounts.filter((account) => {
    const age = daysSince(account.asOf);
    return age === null || age > STALE_DAYS[account.mode];
  });

  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Souhrn portfolia" className="grid gap-3 lg:grid-cols-[2fr_1fr_1fr]">
        <Metric
          label="Celková hodnota"
          value={CZK.format(totalCzk)}
          detail={
            totalPnlCzk === null ? (
              'Výsledek spočítá Orbit, až bude znát vklady.'
            ) : (
              <span className={`inline-flex flex-wrap items-center gap-1 ${toneOf(totalPnlCzk)}`}>
                {totalPnlCzk < 0 ? <TrendDown aria-hidden size={16} /> : <TrendUp aria-hidden size={16} />}
                <MoneyValue>{signed(totalPnlCzk)}</MoneyValue>
                {percent === null ? '' : ` (${PERCENT.format(percent)} %)`}
                <span className="text-ink-muted">oproti vkladům{pnlMissing.length > 0 ? `, bez ${pnlMissing.join(', ')}` : ''}</span>
              </span>
            )
          }
          tone={tone}
          featured
          sensitive
        />
        <Metric label="Vloženo celkem" value={deposited === null ? '—' : CZK.format(deposited)} detail="Vklady minus výběry napříč účty" sensitive />
        <Metric
          label="Účty"
          value={String(accounts.length)}
          detail={stale.length === 0 ? 'Všechny hodnoty jsou aktuální' : `K aktualizaci: ${stale.map((account) => account.name).join(', ')}`}
        />
      </section>

      <section className="flex flex-col gap-4" aria-label="Vývoj portfolia">
        <SectionHeader title="Vývoj portfolia" description="Hodnota všech účtů v CZK a kolik z ní tvoří vložené peníze. Rozdíl je zisk nebo ztráta." />
        <OverviewChart history={history} />
      </section>

      <section className="flex flex-col gap-4" aria-label="Účty v portfoliu">
        <SectionHeader title="Účty" description="Podíl na celku, výsledek a stáří hodnoty. Kliknutím otevřete detail účtu." />
        <ul className="surface divide-y divide-line overflow-hidden">
          {sorted.map((account) => {
            const share = account.valueCzk !== null && totalCzk > 0 ? (account.valueCzk / totalCzk) * 100 : null;
            const accountDeposited = account.valueCzk !== null && account.pnlCzk !== null ? account.valueCzk - account.pnlCzk : null;
            const accountPercent = account.pnlCzk !== null && accountDeposited ? (account.pnlCzk / accountDeposited) * 100 : null;
            const age = daysSince(account.asOf);
            const isStale = age === null || age > STALE_DAYS[account.mode];
            return (
              <li key={account.accountId}>
                <button
                  type="button"
                  onClick={() => onOpen(account.accountId)}
                  className="group grid w-full gap-3 px-4 py-4 text-left transition-colors hover:bg-surface-subtle sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] sm:items-center sm:px-5"
                >
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 font-semibold">
                      <span className="truncate">{account.name}</span>
                      <span className="rounded-md border border-line px-1.5 py-0.5 text-[0.65rem] font-medium uppercase tracking-wide text-ink-muted">
                        {account.mode === 'LIVE' ? 'API' : 'Ručně'}
                      </span>
                    </p>
                    <p className={`mt-1 text-xs ${isStale ? 'text-warning' : 'text-ink-muted'}`}>
                      {age === null ? 'Zatím bez hodnoty' : age === 0 ? 'Aktualizováno dnes' : `Aktualizováno před ${age} ${age === 1 ? 'dnem' : 'dny'}`}
                      {isStale && age !== null ? ' · zadejte novou hodnotu' : ''}
                    </p>
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-baseline justify-between gap-2 text-xs text-ink-muted">
                      <span>Podíl</span>
                      <span className="tabular">{share === null ? '—' : `${PERCENT.format(share)} %`}</span>
                    </div>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-subtle" aria-hidden>
                      <div className="h-full rounded-full bg-accent transition-[width] duration-500 ease-out" style={{ width: `${Math.max(share ?? 0, share ? 1 : 0)}%` }} />
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3 sm:justify-end">
                    <div className="text-left sm:text-right">
                      <p className="money-value font-semibold">
                        <MoneyValue>{account.valueCzk === null ? '—' : CZK.format(account.valueCzk)}</MoneyValue>
                      </p>
                      <p className={`money-value text-xs font-medium ${toneOf(account.pnlCzk)}`}>
                        {account.pnlCzk === null ? (
                          <span className="text-ink-muted">výsledek neznámý</span>
                        ) : (
                          <>
                            <MoneyValue>{signed(account.pnlCzk)}</MoneyValue>
                            {accountPercent === null ? '' : ` · ${PERCENT.format(accountPercent)} %`}
                          </>
                        )}
                      </p>
                    </div>
                    <CaretRight aria-hidden size={16} className="shrink-0 text-ink-faint transition-transform duration-200 group-hover:translate-x-0.5" />
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function OverviewChart({ history }: { history: OverviewPoint[] }): React.JSX.Element {
  const palette = useChartPalette();
  const hidden = usePrivacyMode();
  const [range, setRange] = useState<(typeof RANGES)[number]['label']>('Vše');
  const days = RANGES.find((option) => option.label === range)?.days ?? null;
  const data = useMemo(() => {
    const last = history.at(-1);
    if (!last || days === null) return history;
    const cutoff = new Date(`${last.day}T00:00:00Z`).getTime() - days * DAY_MS;
    return history.filter((point) => new Date(`${point.day}T00:00:00Z`).getTime() >= cutoff);
  }, [history, days]);

  const first = data[0];
  const last = data.at(-1);
  // Growth over the period without new deposits: change in value minus change in what was paid in.
  const gain = first && last ? last.valueCzk - last.depositedCzk - (first.valueCzk - first.depositedCzk) : null;

  return (
    <div className="surface flex flex-col gap-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex max-w-full gap-1 overflow-x-auto rounded-xl border border-line bg-surface-subtle p-1" aria-label="Rozsah grafu">
          {RANGES.map((option) => (
            <button
              key={option.label}
              type="button"
              onClick={() => setRange(option.label)}
              aria-pressed={range === option.label}
              className={`min-h-8 shrink-0 rounded-lg px-3 text-xs font-semibold transition-colors ${
                range === option.label ? 'bg-[var(--surface-raised)] text-ink shadow-sm' : 'text-ink-muted hover:text-ink'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
        {gain === null || data.length < 2 ? null : (
          <p className="text-sm text-ink-muted">
            Zhodnocení za období{' '}
            <span className={`money-value font-semibold ${toneOf(gain)}`}>
              <MoneyValue>{signed(gain)}</MoneyValue>
            </span>
          </p>
        )}
      </div>

      {data.length < 2 ? (
        <StatusNotice tone="info">Pro toto období zatím nejsou alespoň dva dny s hodnotou.</StatusNotice>
      ) : (
        <>
          <div className="h-72 w-full min-w-0" role="img" aria-label={`Vývoj portfolia, nyní ${last ? CZK.format(last.valueCzk) : ''}`}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 4 }}>
                <CartesianGrid stroke={palette.grid} vertical={false} />
                <XAxis
                  dataKey="day"
                  stroke={palette.axis}
                  tick={{ fill: palette.muted, fontSize: 11 }}
                  tickFormatter={(value: string) => new Date(`${value}T00:00:00Z`).toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric' })}
                  minTickGap={28}
                />
                <YAxis
                  stroke={palette.axis}
                  tick={{ fill: palette.muted, fontSize: 11 }}
                  tickFormatter={(value: number) => (hidden ? '••••' : COMPACT.format(value))}
                  width={54}
                  domain={['auto', 'auto']}
                />
                <Tooltip
                  contentStyle={{ background: palette.surface, border: `1px solid ${palette.grid}`, borderRadius: 12 }}
                  labelFormatter={(value) => new Date(`${String(value)}T00:00:00Z`).toLocaleDateString('cs-CZ', { day: 'numeric', month: 'long', year: 'numeric' })}
                  formatter={(value, name) => [hidden ? '••••' : CZK.format(Number(value)), name === 'valueCzk' ? 'Hodnota' : 'Vloženo']}
                />
                <Line type="monotone" dataKey="depositedCzk" stroke={palette.muted} strokeWidth={1.5} strokeDasharray="4 4" dot={false} isAnimationActive={false} />
                <Line type="monotone" dataKey="valueCzk" stroke={palette.series1} strokeWidth={2} dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div className="flex flex-wrap gap-4 text-xs text-ink-muted">
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-0.5 w-4 rounded-full" style={{ background: palette.series1 }} />
              Hodnota
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-0 w-4 border-t-[1.5px] border-dashed" style={{ borderColor: palette.muted }} />
              Vloženo
            </span>
          </div>
        </>
      )}
    </div>
  );
}
