import { ArrowDownIcon, ArrowUpIcon, CoinsIcon, PiggyBankIcon, ReceiptIcon, TrendUpIcon } from 'phosphor-react-native';
import { Text, View } from 'react-native';

import type { DashboardResponse } from '../lib/response-types';
import { formatMoney } from '../lib/format-money';
import { DashboardMetric } from './dashboard-metric';

/** Mirrors apps/web/components/dashboard/month-summary.tsx. */
type MonthSummaryData = DashboardResponse['monthSummary'];

/** Ignore differences under 15 % or 300 Kč: noise, not a change in habit. */
function averageDelta(amount: number, average: number): 'up' | 'down' | null {
  const difference = amount - average;
  if (Math.abs(difference) < 300 || (average > 0 && Math.abs(difference) / average < 0.15)) return null;
  return difference > 0 ? 'up' : 'down';
}

export function MonthSummary({ data }: { data: MonthSummaryData }): React.JSX.Element {
  const net = Number(data.net);
  const largest = Math.max(...data.expenses.byCategory.map((entry) => Number(entry.amount)), 1);
  const incomeParts = [
    { label: 'Pravidelné', value: data.income.regular },
    { label: 'Jednorázové', value: data.income.oneTime },
    { label: 'Úroky a odměny', value: data.income.interest },
    { label: 'Ostatní', value: data.income.other },
  ].filter((part) => Number(part.value) !== 0);

  return (
    <View className="gap-3">
      <View className="gap-1">
        <Text className="font-sans-semibold text-base text-ink">Měsíc v číslech</Text>
        <Text className="text-sm text-ink-muted">Kolik přišlo, kam to odešlo a kolik zůstalo. Převody mezi vlastními účty se nepočítají.</Text>
      </View>
      <DashboardMetric
        icon={<TrendUpIcon color="#17647c" size={19} weight="duotone" />}
        label="Příjmy"
        value={formatMoney(data.income.total)}
        detail={incomeParts.map((part) => `${part.label} ${formatMoney(part.value)}`).join(' · ')}
      />
      <DashboardMetric
        icon={<ReceiptIcon color="#17647c" size={19} weight="duotone" />}
        label="Výdaje"
        value={formatMoney(data.expenses.total)}
        detail="Vratky jsou odečtené od kategorie, do které patří."
      />
      <DashboardMetric
        href="/(tabs)/portfolio"
        icon={<CoinsIcon color="#17647c" size={19} weight="duotone" />}
        label="Investováno"
        value={formatMoney(data.invested)}
        detail="Převody z účtů na investiční účty, po odečtení výběrů."
      />
      <DashboardMetric
        icon={<PiggyBankIcon color="#17647c" size={19} weight="duotone" />}
        label="Zůstalo"
        value={<Text className={net < 0 ? 'text-critical' : 'text-positive'}>{formatMoney(data.net)}</Text>}
        detail={`${data.savingsRate === null ? 'Bez příjmů nelze spočítat podíl.' : `${data.savingsRate} % příjmů`}${data.recurringSavingsRate !== null && Number(data.income.oneTime) > 0 ? ` · bez jednorázových ${data.recurringSavingsRate} %` : ''}`}
      />
      {data.expenses.byCategory.length > 0 ? (
        <View className="rounded-lg border border-line bg-surface">
          {data.expenses.byCategory.map((entry, index) => {
            const amount = Number(entry.amount);
            const delta = entry.average === null ? null : averageDelta(amount, Number(entry.average));
            return (
              <View key={entry.key ?? 'none'} className={`gap-2 px-4 py-3 ${index > 0 ? 'border-t border-line' : ''}`}>
                <View className="flex-row items-baseline justify-between gap-3">
                  <Text className="font-sans-semibold flex-1 text-sm text-ink">{entry.name}</Text>
                  <Text className="font-sans-medium text-sm text-ink">{formatMoney(entry.amount)}</Text>
                </View>
                <View className="h-1.5 overflow-hidden rounded-full bg-line">
                  <View className={`h-full rounded-full ${entry.key === null ? 'bg-warning' : 'bg-accent'}`} style={{ width: `${(amount / largest) * 100}%` }} />
                </View>
                {entry.average !== null ? (
                  <View className="flex-row items-center gap-1">
                    <Text className="text-xs text-ink-muted">Průměr {data.historyMonths} m.: {formatMoney(entry.average)}</Text>
                    {delta === 'up' ? <ArrowUpIcon color="#a43c3c" size={12} weight="bold" /> : null}
                    {delta === 'down' ? <ArrowDownIcon color="#1c6b4c" size={12} weight="bold" /> : null}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}
