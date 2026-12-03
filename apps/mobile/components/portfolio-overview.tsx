import { CaretRightIcon, TrendDownIcon, TrendUpIcon } from 'phosphor-react-native';
import { useState } from 'react';
import { Text, View } from 'react-native';

import { colors } from '../lib/colors';
import { formatMoney } from '../lib/format-money';
import type { PortfolioResponse } from '../lib/response-types';
import { LineChart } from './line-chart';
import { Pressable } from './pressable';

const DAY_MS = 86_400_000;
/** A value typed in by hand goes stale far sooner than one the API refreshes. */
const STALE_DAYS = { LIVE: 2, MANUAL: 14 } as const;
const PERIODS = [
  { label: '1M', days: 31 },
  { label: '6M', days: 183 },
  { label: '1R', days: 366 },
  { label: 'Vše', days: null },
] as const;

function signedMoney(value: number): string {
  return `${value > 0 ? '+' : ''}${formatMoney(String(value), 'CZK')}`;
}

function percent(value: number): string {
  return `${value.toLocaleString('cs-CZ', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
}

function toneOf(value: number | null): string {
  return value === null || value === 0 ? 'text-ink-muted' : value < 0 ? 'text-critical' : 'text-positive';
}

function daysSince(iso: string | null): number | null {
  return iso ? Math.floor((Date.now() - new Date(iso).getTime()) / DAY_MS) : null;
}

/**
 * The portfolio's home: total value and result, the whole portfolio against
 * what was paid in, and every account with its share, result and how fresh
 * its value is. Tapping an account opens its tab.
 */
export function PortfolioOverview({
  summary,
  history,
  onOpen,
}: {
  summary: NonNullable<PortfolioResponse['summary']>;
  history: NonNullable<PortfolioResponse['history']>;
  onOpen: (accountId: string) => void;
}): React.JSX.Element {
  const [period, setPeriod] = useState<(typeof PERIODS)[number]['label']>('Vše');
  const total = Number(summary.totalCzk);
  const pnl = summary.totalPnlCzk === null ? null : Number(summary.totalPnlCzk);
  const deposited = pnl === null ? null : total - pnl;
  const pnlPercent = pnl !== null && deposited ? (pnl / deposited) * 100 : null;

  const days = PERIODS.find((option) => option.label === period)?.days ?? null;
  const lastDay = history.at(-1)?.day;
  const cutoff = lastDay && days !== null ? new Date(`${lastDay}T00:00:00Z`).getTime() - days * DAY_MS : null;
  // pnl here is the gain (value minus deposits), so the chart header shows growth, not new money.
  const points = history
    .map((point) => ({ x: new Date(`${point.day}T00:00:00Z`).getTime(), y: Number(point.valueCzk), pnl: Number(point.valueCzk) - Number(point.depositedCzk), label: point.day }))
    .filter((point) => cutoff === null || point.x >= cutoff)
    .map((point) => ({ ...point, label: new Date(point.x).toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric' }) }));

  const accounts = [...summary.accounts].sort((a, b) => Number(b.valueCzk ?? -1) - Number(a.valueCzk ?? -1));
  const stale = summary.accounts.filter((account) => {
    const age = daysSince(account.asOf);
    return age === null || age > STALE_DAYS[account.mode];
  });

  return (
    <View className="gap-4">
      <View className="rounded-2xl border border-line bg-surface p-6">
        <Text className="text-sm text-ink-muted">Celková hodnota</Text>
        <Text className="font-sans-semibold mt-1 text-4xl text-ink">{formatMoney(summary.totalCzk, 'CZK')}</Text>
        <View className="mt-3 min-h-7 flex-row items-center gap-1.5">
          {pnl === null ? (
            <Text className="text-sm text-ink-muted">Výsledek spočítá Orbit, až bude znát vklady.</Text>
          ) : (
            <>
              {pnl < 0 ? <TrendDownIcon color={colors.critical} size={22} weight="bold" /> : <TrendUpIcon color={colors.positive} size={22} weight="bold" />}
              <Text className={`font-sans-semibold text-lg ${toneOf(pnl)}`}>{signedMoney(pnl)}</Text>
              <Text className="text-sm text-ink-muted">{pnlPercent === null ? '' : `${percent(pnlPercent)} `}oproti vkladům</Text>
            </>
          )}
        </View>
        <View className="mt-4 flex-row gap-x-6 border-t border-line pt-4">
          <View className="flex-1">
            <Text className="text-xs text-ink-muted">Vloženo celkem</Text>
            <Text className="font-sans-medium text-ink">{deposited === null ? '—' : formatMoney(String(deposited), 'CZK')}</Text>
          </View>
          <View className="flex-1">
            <Text className="text-xs text-ink-muted">Účty</Text>
            <Text className="font-sans-medium text-ink">{summary.accounts.length}</Text>
          </View>
        </View>
        <Text className={`mt-3 text-xs ${stale.length > 0 ? 'text-warning' : 'text-ink-faint'}`}>
          {stale.length === 0 ? 'Všechny hodnoty jsou aktuální' : `K aktualizaci: ${stale.map((account) => account.name).join(', ')}`}
          {summary.pnlMissing.length > 0 ? ` · výsledek bez ${summary.pnlMissing.join(', ')}` : ''}
        </Text>
      </View>

      <View className="gap-2">
        <Text className="font-sans-semibold text-base text-ink">Vývoj portfolia</Text>
        <LineChart points={points} currency="CZK" />
        <View className="flex-row gap-1.5">
          {PERIODS.map((option) => (
            <Pressable
              key={option.label}
              onPress={() => setPeriod(option.label)}
              accessibilityLabel={`Období ${option.label}`}
              className={`flex-1 items-center rounded-full border px-3 py-1.5 ${period === option.label ? 'border-accent bg-accent' : 'border-line bg-surface'}`}
            >
              <Text className={`text-sm font-sans-medium ${period === option.label ? 'text-accent-foreground' : 'text-ink'}`}>{option.label}</Text>
            </Pressable>
          ))}
        </View>
        <Text className="text-xs text-ink-muted">Číslo nad grafem je zhodnocení za období, nové vklady nezapočítává.</Text>
      </View>

      <View className="gap-2">
        <Text className="font-sans-semibold text-base text-ink">Účty</Text>
        {accounts.map((account) => {
          const value = account.valueCzk === null ? null : Number(account.valueCzk);
          const accountPnl = account.pnlCzk === null ? null : Number(account.pnlCzk);
          const share = value !== null && total > 0 ? (value / total) * 100 : null;
          const accountDeposited = value !== null && accountPnl !== null ? value - accountPnl : null;
          const accountPercent = accountPnl !== null && accountDeposited ? (accountPnl / accountDeposited) * 100 : null;
          const age = daysSince(account.asOf);
          const isStale = age === null || age > STALE_DAYS[account.mode];
          return (
            <Pressable
              key={account.accountId}
              onPress={() => onOpen(account.accountId)}
              accessibilityLabel={`Otevřít ${account.name}`}
              className="rounded-lg border border-line bg-surface p-3 active:bg-surface-subtle"
            >
              <View className="flex-row items-center justify-between gap-3">
                <View className="flex-1">
                  <View className="flex-row items-center gap-2">
                    <Text className="font-sans-semibold shrink text-ink" numberOfLines={1}>{account.name}</Text>
                    <Text className="rounded border border-line px-1 text-[10px] uppercase text-ink-muted">{account.mode === 'LIVE' ? 'API' : 'Ručně'}</Text>
                  </View>
                  <Text className={`text-xs ${isStale ? 'text-warning' : 'text-ink-muted'}`}>
                    {age === null ? 'Zatím bez hodnoty' : age === 0 ? 'Aktualizováno dnes' : `Před ${age} ${age === 1 ? 'dnem' : 'dny'}`}
                    {isStale && age !== null ? ' · zadejte novou hodnotu' : ''}
                  </Text>
                </View>
                <View className="items-end">
                  <Text className="font-sans-medium text-ink">{value === null ? '—' : formatMoney(String(value), 'CZK')}</Text>
                  <Text className={`text-xs font-sans-medium ${toneOf(accountPnl)}`}>
                    {accountPnl === null ? 'výsledek neznámý' : `${signedMoney(accountPnl)}${accountPercent === null ? '' : ` · ${percent(accountPercent)}`}`}
                  </Text>
                </View>
                <CaretRightIcon color={colors.inkMuted} size={14} />
              </View>
              <View className="mt-2.5 flex-row items-center gap-2">
                <View className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-subtle">
                  <View className="h-full rounded-full bg-accent" style={{ width: `${Math.max(share ?? 0, share ? 1 : 0)}%` }} />
                </View>
                <Text className="w-12 text-right text-xs text-ink-muted">{share === null ? '—' : percent(share)}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
