import { useScrollToTop } from 'expo-router';
import { ArrowsClockwiseIcon, MagnifyingGlassIcon, PencilSimpleIcon, TrendDownIcon, TrendUpIcon } from 'phosphor-react-native';
import { useRef, useState } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import Animated, { Easing, FadeIn, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { LineChart } from '../../components/line-chart';
import { PortfolioOverview } from '../../components/portfolio-overview';
import { Pressable } from '../../components/pressable';
import { ListSkeleton, SkeletonCard } from '../../components/skeleton';
import { TextField } from '../../components/text-field';
import { usePortfolio, usePrefetchPortfolioAccounts, useRecordPortfolioValue, useRefreshPortfolio, useSetOpeningDeposit } from '../../hooks/use-portfolio';
import { colors } from '../../lib/colors';
import { haptics } from '../../lib/haptics';
import { formatMoney } from '../../lib/format-money';
import { parseSnapshotRawData, type PortfolioPosition } from '../../lib/portfolio-parse';

const QUANTITY_FORMAT = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 4 });

// Same set Trading 212's own app uses (1D/1W/1M/3M/YTD/1Y/MAX), Czech-labeled.
const CHART_PERIODS: { label: string; cutoff: () => number | null }[] = [
  { label: '1D', cutoff: () => Date.now() - 1 * 24 * 60 * 60 * 1000 },
  { label: '1T', cutoff: () => Date.now() - 7 * 24 * 60 * 60 * 1000 },
  { label: '1M', cutoff: () => Date.now() - 30 * 24 * 60 * 60 * 1000 },
  { label: '3M', cutoff: () => Date.now() - 90 * 24 * 60 * 60 * 1000 },
  { label: 'YTD', cutoff: () => new Date(new Date().getFullYear(), 0, 1).getTime() },
  { label: '1R', cutoff: () => Date.now() - 365 * 24 * 60 * 60 * 1000 },
  { label: 'Vše', cutoff: () => null },
];

const OVERVIEW_TAB = 'overview';

type PositionSortKey = 'value' | 'name' | 'pnl';

const SORT_OPTIONS: { key: PositionSortKey; label: string }[] = [
  { key: 'value', label: 'Hodnota' },
  { key: 'pnl', label: 'Zisk/ztráta' },
  { key: 'name', label: 'Název' },
];

function Chip({ label, active, onPress, className = '' }: { label: string; active: boolean; onPress: () => void; className?: string }): React.JSX.Element {
  return (
    <Pressable
      onPress={onPress}
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      className={`items-center rounded-full border px-3 py-1.5 active:bg-surface-subtle ${active ? 'border-accent bg-accent-soft' : 'border-line bg-surface'} ${className}`}
    >
      <Text className={`text-xs font-sans-medium ${active ? 'text-accent' : 'text-ink-muted'}`}>{label}</Text>
    </Pressable>
  );
}

/** Icon spins while `pending` — the button's own layout (icon + label) never changes shape or collapses into a bare spinner. */
function RefreshButton({ pending, onPress }: { pending: boolean; onPress: () => void }): React.JSX.Element {
  const rotation = useSharedValue(0);
  rotation.value = pending ? withRepeat(withTiming(360, { duration: 800, easing: Easing.linear }), -1) : withTiming(0, { duration: 150 });
  const iconStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${rotation.value}deg` }] }));

  return (
    <Pressable
      onPress={onPress}
      disabled={pending}
      accessibilityLabel="Obnovit"
      className={`flex-row items-center justify-center gap-2 rounded-lg bg-accent py-3 ${pending ? 'opacity-70' : 'active:bg-accent-hover'}`}
    >
      <Animated.View style={iconStyle}>
        <ArrowsClockwiseIcon color={colors.accentForeground} size={16} weight="bold" />
      </Animated.View>
      <Text className="font-sans-medium text-accent-foreground">Obnovit</Text>
    </Pressable>
  );
}

function ManualValueForm({
  pending,
  error,
  value,
  onChange,
  onSubmit,
}: {
  pending: boolean;
  error: string | null;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
}): React.JSX.Element {
  const incomplete = value.trim() === '';
  return (
    <View className="gap-2">
      <Text className="font-sans-medium text-ink">Aktuální hodnota z aplikace</Text>
      <TextField variant="money" placeholder="Hodnota k dnešku" value={value} onChangeText={onChange} />
      {error ? <Text className="text-sm text-critical">{error}</Text> : null}
      <Pressable
        onPress={onSubmit}
        disabled={pending || incomplete}
        accessibilityLabel="Uložit hodnotu"
        className={`items-center rounded-lg bg-accent py-3 ${pending || incomplete ? 'opacity-60' : 'active:bg-accent-hover'}`}
      >
        <Text className="font-sans-medium text-accent-foreground">{pending ? 'Ukládám…' : 'Uložit hodnotu'}</Text>
      </Pressable>
    </View>
  );
}

/** Cash paid in before Orbit has any record of it; later deposits come in on their own. */
function OpeningDepositEditor({ accountId, currency, openingDeposit }: { accountId: string; currency: string; openingDeposit: string | null }): React.JSX.Element {
  const setOpeningDeposit = useSetOpeningDeposit();
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState(openingDeposit ?? '');

  function save(next: string | null): void {
    setOpeningDeposit.mutate(
      { accountId, amount: next === null || next.trim() === '' ? null : next.replace(',', '.') },
      { onSuccess: () => setEditing(false) },
    );
  }

  if (!editing) {
    return (
      <View className="flex-row items-center justify-between gap-3">
        <View className="flex-1">
          <Text className="font-sans-medium text-ink">Počáteční vklad</Text>
          <Text className="text-xs text-ink-muted">
            {openingDeposit === null ? 'Nezadán. Kolik jste vložili, než Orbit začal evidovat vklady.' : `${formatMoney(openingDeposit, currency)} před začátkem evidence`}
          </Text>
        </View>
        <Pressable
          onPress={() => {
            haptics.tapLight();
            setAmount(openingDeposit ?? '');
            setEditing(true);
          }}
          accessibilityLabel="Upravit počáteční vklad"
          className="flex-row items-center gap-1.5 rounded-lg border border-line px-3 py-2 active:bg-surface-subtle"
        >
          <PencilSimpleIcon color={colors.ink} size={14} weight="bold" />
          <Text className="text-sm font-sans-medium text-ink">Upravit</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View className="gap-2">
      <Text className="font-sans-medium text-ink">Počáteční vklad</Text>
      <TextField variant="money" placeholder="Vklady minus výběry před evidencí" value={amount} onChangeText={setAmount} />
      {setOpeningDeposit.isError ? <Text className="text-sm text-critical">{setOpeningDeposit.error.message}</Text> : null}
      <View className="flex-row gap-2">
        <Pressable
          onPress={() => save(amount)}
          disabled={setOpeningDeposit.isPending}
          accessibilityLabel="Uložit počáteční vklad"
          className={`flex-1 items-center rounded-lg bg-accent py-3 ${setOpeningDeposit.isPending ? 'opacity-60' : 'active:bg-accent-hover'}`}
        >
          <Text className="font-sans-medium text-accent-foreground">{setOpeningDeposit.isPending ? 'Ukládám…' : 'Uložit'}</Text>
        </Pressable>
        <Pressable onPress={() => setEditing(false)} accessibilityLabel="Zrušit" className="items-center rounded-lg border border-line px-4 py-3 active:bg-surface-subtle">
          <Text className="font-sans-medium text-ink">Zrušit</Text>
        </Pressable>
      </View>
    </View>
  );
}

function Stat({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <View className="flex-1">
      <Text className="text-xs text-ink-muted">{label}</Text>
      <Text className="font-sans-medium text-ink">{value}</Text>
    </View>
  );
}

function positionMatches(position: PortfolioPosition, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return position.name.toLowerCase().includes(q) || position.ticker.toLowerCase().includes(q);
}

export default function PortfolioScreen(): React.JSX.Element {
  // The overview is the portfolio's home; an account id opens that account's tab.
  const [tab, setTab] = useState<string>(OVERVIEW_TAB);
  const accountId = tab === OVERVIEW_TAB ? null : tab;
  const { data, isPending, isError, error, refetch, isPlaceholderData } = usePortfolio(accountId);
  usePrefetchPortfolioAccounts(data?.accounts.map((account) => account.id) ?? []);
  const refresh = useRefreshPortfolio();
  const recordValue = useRecordPortfolioValue();
  const [valueInput, setValueInput] = useState('');
  const [chartPeriod, setChartPeriod] = useState('Vše');
  const [positionQuery, setPositionQuery] = useState('');
  const [sortKey, setSortKey] = useState<PositionSortKey>('value');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  // Deliberately local, not tied to isRefetching: that flag also flips true
  // for the background refetch the "Obnovit" button's own invalidateQueries
  // triggers, which raced with refresh.isPending clearing and made the pull
  // spinner pop in right after the button's spinner stopped — two spins for
  // one tap. A pull only ever sets this itself, so it can never react to
  // anything the button does.
  const [pulling, setPulling] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  useScrollToTop(scrollRef);

  async function handlePullRefresh(): Promise<void> {
    haptics.tapLight();
    setPulling(true);
    try {
      await refetch();
    } finally {
      setPulling(false);
    }
  }

  if (isPending) {
    return (
      <View className="flex-1 gap-4 bg-canvas p-4">
        <SkeletonCard />
        <ListSkeleton rows={4} />
      </View>
    );
  }

  if (isError) {
    return (
      <View className="flex-1 items-center justify-center bg-canvas px-6">
        <Text className="text-center text-critical">{error instanceof Error ? error.message : 'Portfolio se nepodařilo načíst'}</Text>
      </View>
    );
  }

  const selectedAccount = data.accounts.find((account) => account.id === data.selectedAccountId) ?? null;
  if (!selectedAccount) {
    return (
      <View className="flex-1 items-center justify-center bg-canvas px-6">
        <Text className="text-center text-ink-muted">Zatím žádný investiční účet. Přidejte ho ve webové aplikaci v Účtech.</Text>
      </View>
    );
  }

  const latest = data.snapshots.at(-1) ?? null;
  // Only Trading 212 has a live API; every other account is valued by hand.
  const manual = selectedAccount.mode === 'MANUAL';
  const currency = (latest?.currency ?? selectedAccount.currency).trim().toUpperCase();
  const parsed = !manual && latest ? parseSnapshotRawData(latest.rawData) : null;
  const result = latest?.unrealizedPnl ? Number(latest.unrealizedPnl) : null;
  const deposits = latest?.netDeposits ?? (latest?.unrealizedPnl ? String(Number(latest.balance) - Number(latest.unrealizedPnl)) : null);
  const basis = manual ? (deposits === null ? null : Number(deposits)) : latest?.investedValue && result !== null ? Number(latest.investedValue) - result : null;
  const percent = result !== null && basis ? (result / basis) * 100 : null;

  const activePeriod = CHART_PERIODS.find((period) => period.label === chartPeriod) ?? CHART_PERIODS[CHART_PERIODS.length - 1];
  const chartCutoff = activePeriod?.cutoff() ?? null;
  // Only snapshots in the latest one's currency, the same guard the web page
  // applies. The API returns the whole (bounded) history; periods filter here.
  const historyPoints = data.snapshots
    .filter((snapshot) => snapshot.currency.trim().toUpperCase() === currency)
    .filter((snapshot) => chartCutoff === null || new Date(snapshot.capturedAt).getTime() >= chartCutoff)
    .map((snapshot) => ({
      x: new Date(snapshot.capturedAt).getTime(),
      y: Number(snapshot.balance),
      pnl: snapshot.unrealizedPnl ? Number(snapshot.unrealizedPnl) : null,
      label: new Date(snapshot.capturedAt).toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric' }),
    }));

  const positions = parsed?.positions ?? [];
  const filteredPositions = positions.filter((position) => positionMatches(position, positionQuery));
  const sortedPositions = [...filteredPositions].sort((a, b) => {
    const factor = sortDir === 'desc' ? -1 : 1;
    if (sortKey === 'name') return factor * a.name.localeCompare(b.name, 'cs');
    if (sortKey === 'pnl') return factor * (a.unrealizedProfitLoss - b.unrealizedProfitLoss);
    return factor * (a.value - b.value);
  });

  function submitValue(id: string): void {
    recordValue.mutate({ accountId: id, day: new Date().toISOString().slice(0, 10), value: valueInput.replace(',', '.') }, { onSuccess: () => setValueInput('') });
  }

  function handleSortPress(key: PositionSortKey): void {
    haptics.tapLight();
    if (key === sortKey) {
      setSortDir((current) => (current === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir('desc');
    }
  }

  const showOverview = tab === OVERVIEW_TAB && data.summary !== null && data.accounts.length > 1;

  function selectTab(id: string): void {
    if (id === tab) return;
    haptics.tapLight();
    setValueInput('');
    setPositionQuery('');
    setTab(id);
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  }

  const resultTone = result === null || result === 0 ? 'text-ink' : result < 0 ? 'text-critical' : 'text-positive';

  return (
    <ScrollView
      ref={scrollRef}
      className="flex-1 bg-canvas"
      contentContainerClassName="gap-4 p-4"
      refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => void handlePullRefresh()} tintColor={colors.accent} />}
    >
      {data.accounts.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-1.5">
          {data.summary ? <Chip label="Přehled" active={showOverview} onPress={() => selectTab(OVERVIEW_TAB)} /> : null}
          {data.accounts.map((account) => (
            <Chip key={account.id} label={account.name} active={!showOverview && account.id === selectedAccount.id} onPress={() => selectTab(account.id)} />
          ))}
        </ScrollView>
      ) : null}

      {showOverview && data.summary ? (
        <Animated.View key={OVERVIEW_TAB} entering={FadeIn.duration(220)}>
          <PortfolioOverview summary={data.summary} history={data.history ?? []} onOpen={selectTab} />
        </Animated.View>
      ) : (
        // Keyed by the account shown, so each switch fades the new one in.
        <Animated.View key={selectedAccount.id} entering={FadeIn.duration(220)} className={`gap-4 ${isPlaceholderData ? 'opacity-50' : ''}`}>
        {parsed && parsed.integrityIssues.length > 0 ? (
          <View className="rounded-lg border border-warning/25 bg-warning-soft p-3">
            <Text className="text-sm text-warning">
              Poskytovatel uložil neplatný {parsed.integrityIssues.join(' a ')}. Základní hodnoty níže pocházejí z databáze, ale podrobnosti nepovažujte za spolehlivé.
            </Text>
          </View>
        ) : null}

        <View className="rounded-2xl border border-line bg-surface p-6">
          <Text className="text-sm text-ink-muted">{selectedAccount.name}</Text>
          <Text className="font-sans-semibold mt-1 text-4xl text-ink">{latest ? formatMoney(latest.balance, currency) : '—'}</Text>

          <View className="mt-3 min-h-7 flex-row items-center gap-1.5">
            {latest === null ? (
              <Text className="text-sm text-ink-muted">{manual ? 'Zadejte první hodnotu z aplikace níže.' : 'Obnovte pro první snímek.'}</Text>
            ) : result === null ? (
              <Text className="text-sm text-ink-muted">Výsledek spočítá Orbit, až bude znát vklady.</Text>
            ) : (
              <>
                {result < 0 ? <TrendDownIcon color={colors.critical} size={22} weight="bold" /> : <TrendUpIcon color={colors.positive} size={22} weight="bold" />}
                <Text className={`font-sans-semibold text-lg ${resultTone}`}>
                  {result > 0 ? '+' : ''}
                  {formatMoney(String(result), currency)}
                </Text>
                <Text className="text-sm text-ink-muted">
                  {percent === null ? '' : `${percent > 0 ? '+' : ''}${percent.toLocaleString('cs-CZ', { maximumFractionDigits: 1 })} % `}
                  {manual ? 'oproti vkladům' : 'nerealizovaný'}
                </Text>
              </>
            )}
          </View>

          <View className="mt-4 flex-row gap-x-6 gap-y-2 border-t border-line pt-4">
            {manual ? (
              <>
                <Stat label="Vloženo celkem" value={deposits === null ? '—' : formatMoney(deposits, currency)} />
                <Stat label="Počáteční vklad" value={selectedAccount.openingDeposit === null ? '—' : formatMoney(selectedAccount.openingDeposit, currency)} />
              </>
            ) : (
              <>
                <Stat label="Hodnota pozic" value={latest?.investedValue ? formatMoney(latest.investedValue, currency) : '—'} />
                <Stat label="Hotovost" value={latest?.cashBalance ? formatMoney(latest.cashBalance, currency) : '—'} />
              </>
            )}
          </View>
          <Text className="mt-3 text-xs text-ink-faint">
            {latest
              ? `Aktualizováno ${new Date(latest.updatedAt).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })}`
              : 'Zatím bez hodnoty'}
          </Text>
        </View>

        <View className="gap-2">
          <Text className="font-sans-semibold text-base text-ink">Vývoj hodnoty</Text>
          <LineChart points={historyPoints} currency={currency} />
          <View className="flex-row gap-1.5">
            {CHART_PERIODS.map((period) => (
              <Chip key={period.label} label={period.label} active={chartPeriod === period.label} onPress={() => setChartPeriod(period.label)} className="flex-1" />
            ))}
          </View>
        </View>

        <View className="gap-2">
          <Text className="font-sans-semibold text-base text-ink">{manual ? 'Hodnota a vklady' : 'Synchronizace'}</Text>
          <View className="gap-4 rounded-lg border border-line bg-surface p-3">
            {manual ? (
              <>
                <Text className="text-xs text-ink-muted">Účet nemá API. Hodnotu opište z aplikace; výsledek je hodnota minus vklady.</Text>
                <ManualValueForm
                  pending={recordValue.isPending}
                  error={recordValue.isError ? recordValue.error.message : null}
                  value={valueInput}
                  onChange={setValueInput}
                  onSubmit={() => submitValue(selectedAccount.id)}
                />
                <View className="border-t border-line pt-4">
                  <OpeningDepositEditor
                    key={`${selectedAccount.id}:${selectedAccount.openingDeposit ?? ''}`}
                    accountId={selectedAccount.id}
                    currency={currency}
                    openingDeposit={selectedAccount.openingDeposit}
                  />
                </View>
              </>
            ) : (
              <>
                <Text className="text-xs text-ink-muted">Trading 212 se načítá přes API.</Text>
                <RefreshButton pending={refresh.isPending} onPress={() => refresh.mutate()} />
                {refresh.isError ? <Text className="text-sm text-critical">{refresh.error instanceof Error ? refresh.error.message : 'Synchronizace selhala'}</Text> : null}
              </>
            )}
          </View>
        </View>

        {!manual && positions.length > 0 ? (
          <View className="gap-2">
            <Text className="font-sans-semibold text-base text-ink">Otevřené pozice ({positions.length})</Text>

            <View className="flex-row items-center gap-2 rounded-lg border border-line bg-surface px-3">
              <MagnifyingGlassIcon color={colors.inkMuted} size={16} weight="regular" />
              <TextField
                className="flex-1 border-0 bg-transparent px-0 py-2"
                placeholder="Hledat pozici…"
                value={positionQuery}
                onChangeText={setPositionQuery}
                returnKeyType="search"
              />
            </View>

            <View className="flex-row flex-wrap gap-1.5">
              {SORT_OPTIONS.map((option) => (
                <Chip
                  key={option.key}
                  label={sortKey === option.key ? `${option.label} ${sortDir === 'desc' ? '↓' : '↑'}` : option.label}
                  active={sortKey === option.key}
                  onPress={() => handleSortPress(option.key)}
                />
              ))}
            </View>

            {sortedPositions.length === 0 ? (
              <Text className="py-4 text-center text-sm text-ink-muted">Žádná pozice neodpovídá hledání.</Text>
            ) : (
              sortedPositions.map((position) => (
                <View key={position.id} className="rounded-lg border border-line bg-surface p-3">
                  <View className="flex-row items-center justify-between">
                    <View className="flex-1 pr-3">
                      <Text className="font-sans-semibold text-ink" numberOfLines={1}>{position.name}</Text>
                      <Text className="text-xs text-ink-muted">{position.ticker}</Text>
                    </View>
                    <Text className="font-sans-medium text-ink">{formatMoney(String(position.value), currency)}</Text>
                  </View>
                  <View className="mt-2 flex-row justify-between">
                    <Text className="text-xs text-ink-muted">Množství: {QUANTITY_FORMAT.format(position.quantity)}</Text>
                    <Text className={`font-sans-medium text-xs ${position.unrealizedProfitLoss < 0 ? 'text-critical' : 'text-positive'}`}>
                      {formatMoney(String(position.unrealizedProfitLoss), currency)}
                    </Text>
                  </View>
                </View>
              ))
            )}
          </View>
        ) : null}
      </Animated.View>
      )}
    </ScrollView>
  );
}
