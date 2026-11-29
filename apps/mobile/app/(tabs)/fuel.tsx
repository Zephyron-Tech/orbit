import { useScrollToTop } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import { CalendarBlankIcon, CaretDownIcon, GasPumpIcon, ReceiptIcon, TagIcon, UploadSimpleIcon, WalletIcon, WarningCircleIcon, type Icon } from 'phosphor-react-native';
import { useRef, useState } from 'react';
import { Alert, RefreshControl, ScrollView, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { Badge } from '../../components/badge';
import { Button } from '../../components/button';
import { Pressable } from '../../components/pressable';
import { ListSkeleton, SkeletonCard } from '../../components/skeleton';
import { useFuel } from '../../hooks/use-fuel';
import {
  useImportFuelReceipt,
  useImportFuelSales,
  useImportFuelTopups,
  useRematchFuelReceipts,
  type FuelImportSummary,
  type FuelReceiptUploadResult,
  type FuelTopUpImportSummary,
  type PickedFile,
} from '../../hooks/use-import';
import { colors } from '../../lib/colors';
import { haptics } from '../../lib/haptics';
import { formatDate } from '../../lib/format-date';
import { formatMoney } from '../../lib/format-money';
import { formatPeriod } from '../../lib/period';
import type { FuelMonthlyRow } from '../../lib/response-types';

/** "1 účtenka" / "2 účtenky" / "5 účtenek" — same rule apps/web's fuel page follows. */
function pluralizeReceipt(count: number): string {
  if (count === 1) return `${count} účtenka`;
  if (count >= 2 && count <= 4) return `${count} účtenky`;
  return `${count} účtenek`;
}

const LITERS = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 2 });

async function pickFiles(type: string | string[], multiple: boolean): Promise<PickedFile[]> {
  const result = await DocumentPicker.getDocumentAsync({ type, multiple });
  if (result.canceled) return [];
  return result.assets.map((asset) => ({ uri: asset.uri, name: asset.name, mimeType: asset.mimeType ?? 'application/octet-stream' }));
}

function SectionTitle({ children, aside }: { children: string; aside?: string }): React.JSX.Element {
  return (
    <View className="flex-row items-baseline justify-between">
      <Text className="font-sans-semibold text-base text-ink">{children}</Text>
      {aside ? <Text className="text-xs text-ink-muted">{aside}</Text> : null}
    </View>
  );
}

function Notice({ tone, title, actions, children }: { tone: 'info' | 'warning'; title?: string; actions?: React.ReactNode; children: React.ReactNode }): React.JSX.Element {
  const classes = tone === 'warning' ? 'border-warning/25 bg-warning-soft' : 'border-accent/25 bg-accent-soft';
  return (
    <View className={`gap-1 rounded-lg border p-3 ${classes}`}>
      {title ? <Text className="font-sans-semibold text-sm text-ink">{title}</Text> : null}
      <Text className="text-sm text-ink">{children}</Text>
      {actions}
    </View>
  );
}

/** One row of a preview/receipt list: left block (title + detail), right block (amount + status). */
function ListRow({ title, detail, amount, status, last }: { title: string; detail: string; amount: string; status: React.ReactNode; last: boolean }): React.JSX.Element {
  return (
    <View className={`flex-row items-center justify-between gap-3 p-3 ${last ? '' : 'border-b border-line'}`}>
      <View className="flex-1">
        <Text className="text-sm text-ink" numberOfLines={1}>{title}</Text>
        <Text className="text-xs text-ink-muted">{detail}</Text>
      </View>
      <View className="items-end gap-1">
        <Text className="text-sm font-sans-medium text-ink">{amount}</Text>
        {status}
      </View>
    </View>
  );
}

function dateTime(iso: string): string {
  return new Date(iso).toLocaleString('cs-CZ', { timeZone: 'UTC' });
}

function ImportCard({ icon: IconComponent, title, subtitle, children }: { icon: Icon; title: string; subtitle: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <View className="gap-3 rounded-lg border border-line bg-surface p-3">
      <View className="flex-row items-center gap-2">
        <IconComponent color={colors.inkMuted} size={18} weight="regular" />
        <View className="flex-1">
          <Text className="font-sans-semibold text-sm text-ink">{title}</Text>
          <Text className="text-xs text-ink-muted">{subtitle}</Text>
        </View>
      </View>
      {children}
    </View>
  );
}

/** Dry-run preview of the Sales.xls purchase export; saving re-sends the same file with dryRun=false. */
function SalesImport(): React.JSX.Element {
  const importSales = useImportFuelSales();
  const [file, setFile] = useState<PickedFile | null>(null);
  const [preview, setPreview] = useState<FuelImportSummary | null>(null);

  async function handlePick(): Promise<void> {
    const [picked] = await pickFiles(['application/vnd.ms-excel', 'application/octet-stream'], false);
    if (!picked) return;
    setFile(picked);
    setPreview(null);
    importSales.mutate(
      { file: picked, dryRun: true },
      { onSuccess: setPreview, onError: (error) => Alert.alert('Import se nezdařil', error.message) },
    );
  }

  function handleSave(): void {
    if (!file) return;
    importSales.mutate(
      { file, dryRun: false },
      {
        onSuccess: () => {
          setPreview(null);
          setFile(null);
        },
        onError: (error) => Alert.alert('Import se nezdařil', error.message),
      },
    );
  }

  return (
    <ImportCard icon={GasPumpIcon} title="Import čerpaného kreditu" subtitle="Historie nákupů (.xls)">
      <Button variant="secondary" icon={UploadSimpleIcon} loading={importSales.isPending && !preview} onPress={() => void handlePick()}>
        {file ? file.name : 'Vybrat soubor'}
      </Button>
      {preview ? (
        <View className="gap-2 rounded-lg bg-surface-subtle p-3">
          <Text className="text-sm text-ink">
            {preview.rowCount} řádků · {preview.inserted} nových · {preview.skipped} duplicitních · {preview.failed} chybných
          </Text>
          {preview.preview.length > 0 ? (
            <View className="rounded-lg border border-line bg-surface">
              {preview.preview.map((row, index) => (
                <ListRow
                  key={`${row.purchasedAt}-${row.amountCzk}-${index}`}
                  title={row.stationName}
                  detail={`${dateTime(row.purchasedAt)} · ${LITERS.format(Number(row.quantityLiters))} l`}
                  amount={formatMoney(row.amountCzk)}
                  status={<Text className={`text-xs ${row.duplicate ? 'text-ink-muted' : 'text-positive'}`}>{row.duplicate ? 'duplicita' : 'nové'}</Text>}
                  last={index === preview.preview.length - 1}
                />
              ))}
            </View>
          ) : null}
          {preview.inserted > 0 ? (
            <Button variant="primary" loading={importSales.isPending} onPress={handleSave}>
              {`Uložit ${preview.inserted} nových nákupů`}
            </Button>
          ) : (
            <Text className="text-xs text-ink-muted">Nic nového k uložení.</Text>
          )}
        </View>
      ) : null}
    </ImportCard>
  );
}

/** Dry-run preview of the ChargingPrepaids.xls top-up export. */
function TopUpsImport(): React.JSX.Element {
  const importTopups = useImportFuelTopups();
  const [file, setFile] = useState<PickedFile | null>(null);
  const [preview, setPreview] = useState<FuelTopUpImportSummary | null>(null);

  async function handlePick(): Promise<void> {
    const [picked] = await pickFiles(['application/vnd.ms-excel', 'application/octet-stream'], false);
    if (!picked) return;
    setFile(picked);
    setPreview(null);
    importTopups.mutate(
      { file: picked, dryRun: true },
      { onSuccess: setPreview, onError: (error) => Alert.alert('Import se nezdařil', error.message) },
    );
  }

  function handleSave(): void {
    if (!file) return;
    importTopups.mutate(
      { file, dryRun: false },
      {
        onSuccess: () => {
          setPreview(null);
          setFile(null);
        },
        onError: (error) => Alert.alert('Import se nezdařil', error.message),
      },
    );
  }

  return (
    <ImportCard icon={WalletIcon} title="Import dobitého kreditu" subtitle="Historie vkladů (.xls)">
      <Button variant="secondary" icon={UploadSimpleIcon} loading={importTopups.isPending && !preview} onPress={() => void handlePick()}>
        {file ? file.name : 'Vybrat soubor'}
      </Button>
      {preview ? (
        <View className="gap-2 rounded-lg bg-surface-subtle p-3">
          <Text className="text-sm text-ink">
            {preview.rowCount} řádků · {preview.inserted} nových · {preview.skipped} duplicitních · {preview.failed} chybných
          </Text>
          {preview.preview.length > 0 ? (
            <View className="rounded-lg border border-line bg-surface">
              {preview.preview.map((row, index) => (
                <ListRow
                  key={`${row.toppedUpAt}-${row.amountCzk}-${index}`}
                  title={row.method}
                  detail={`${dateTime(row.toppedUpAt)}${row.station ? ` · ${row.station}` : ''}`}
                  amount={formatMoney(row.amountCzk)}
                  status={<Text className={`text-xs ${row.duplicate ? 'text-ink-muted' : 'text-positive'}`}>{row.duplicate ? 'duplicita' : 'nové'}</Text>}
                  last={index === preview.preview.length - 1}
                />
              ))}
            </View>
          ) : null}
          {preview.inserted > 0 ? (
            <Button variant="primary" loading={importTopups.isPending} onPress={handleSave}>
              {`Uložit ${preview.inserted} nových dobití`}
            </Button>
          ) : (
            <Text className="text-xs text-ink-muted">Nic nového k uložení.</Text>
          )}
        </View>
      ) : null}
    </ImportCard>
  );
}

/** Receipt PDFs (several at once): preview shows which would match a purchase, saving re-sends the same files. */
function ReceiptsImport({ pickRef }: { pickRef: React.MutableRefObject<(() => void) | null> }): React.JSX.Element {
  const importReceipts = useImportFuelReceipt();
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [preview, setPreview] = useState<FuelReceiptUploadResult[] | null>(null);

  async function handlePick(): Promise<void> {
    const picked = await pickFiles('application/pdf', true);
    if (picked.length === 0) return;
    setFiles(picked);
    setPreview(null);
    importReceipts.mutate(
      { files: picked, dryRun: true },
      { onSuccess: setPreview, onError: (error) => Alert.alert('Nahrání účtenky se nezdařilo', error.message) },
    );
  }
  pickRef.current = () => void handlePick();

  function handleSave(): void {
    importReceipts.mutate(
      { files, dryRun: false },
      {
        onSuccess: () => {
          setPreview(null);
          setFiles([]);
        },
        onError: (error) => Alert.alert('Nahrání účtenky se nezdařilo', error.message),
      },
    );
  }

  const okCount = preview ? preview.filter((result) => result.ok).length : 0;

  return (
    <ImportCard icon={ReceiptIcon} title="Nahrát účtenky" subtitle="Účtenky (.pdf) obsahují slevu z Tankarty">
      <Button variant="secondary" icon={UploadSimpleIcon} loading={importReceipts.isPending && !preview} onPress={() => void handlePick()}>
        Vybrat soubory
      </Button>
      {preview ? (
        <View className="gap-2 rounded-lg bg-surface-subtle p-3">
          <View className="rounded-lg border border-line bg-surface">
            {preview.map((result, index) =>
              result.ok ? (
                <ListRow
                  key={`${result.filename}-${index}`}
                  title={result.stationName}
                  detail={`${result.filename} · sleva ${formatMoney(result.discountAmount)}`}
                  amount={formatMoney(result.totalAfterDiscount)}
                  status={<Text className={`text-xs ${result.matchedPurchaseId ? 'text-positive' : 'text-warning'}`}>{result.matchedPurchaseId ? 'spárováno' : 'nespárováno'}</Text>}
                  last={index === preview.length - 1}
                />
              ) : (
                <View key={`${result.filename}-${index}`} className={`p-3 ${index === preview.length - 1 ? '' : 'border-b border-line'}`}>
                  <Text className="text-sm text-ink" numberOfLines={1}>{result.filename}</Text>
                  <Text className="text-xs text-critical">{result.error}</Text>
                </View>
              ),
            )}
          </View>
          {okCount > 0 ? (
            <Button variant="primary" loading={importReceipts.isPending} onPress={handleSave}>
              {`Uložit ${okCount} účtenek`}
            </Button>
          ) : (
            <Text className="text-xs text-ink-muted">Nic k uložení.</Text>
          )}
        </View>
      ) : null}
    </ImportCard>
  );
}

function StatCard({
  icon: IconComponent,
  label,
  value,
  detail,
  tone = 'default',
  fullWidth = false,
}: {
  icon: Icon;
  label: string;
  value: string;
  detail: string;
  tone?: 'default' | 'positive' | 'critical';
  fullWidth?: boolean;
}): React.JSX.Element {
  const valueColor = tone === 'positive' ? 'text-positive' : tone === 'critical' ? 'text-critical' : 'text-ink';
  return (
    <View className="gap-1 rounded-lg border border-line bg-surface p-3" style={{ width: fullWidth ? '100%' : '47%' }}>
      <View className="flex-row items-center gap-1.5">
        <IconComponent color={colors.inkMuted} size={14} weight="regular" />
        <Text className="text-xs text-ink-muted" numberOfLines={1}>{label}</Text>
      </View>
      <Text className={`font-sans-semibold text-lg ${valueColor}`} numberOfLines={1}>{value}</Text>
      <Text className="text-xs text-ink-faint" numberOfLines={1}>{detail}</Text>
    </View>
  );
}

/**
 * The rotation lives on a plain RN Animated.View wrapper, not on the SVG
 * icon's own `style` prop — applying an array style (marginLeft +
 * conditional transform) directly to react-native-svg's icon component was
 * what made it vanish after the first rotation instead of just rotating.
 */
function ExpandChevronIcon({ open }: { open: boolean }): React.JSX.Element {
  const rotation = useSharedValue(0);
  rotation.value = withTiming(open ? 180 : 0, { duration: 200 });
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${rotation.value}deg` }] }));

  return (
    <Animated.View style={[{ marginLeft: 8 }, style]}>
      <CaretDownIcon color={colors.inkMuted} size={16} weight="regular" />
    </Animated.View>
  );
}

export default function FuelScreen(): React.JSX.Element {
  const { data, isPending, isError, error, refetch } = useFuel();
  const [expandedMonth, setExpandedMonth] = useState<string | null>(null);
  const rematch = useRematchFuelReceipts();
  const receiptPickRef = useRef<(() => void) | null>(null);
  // Deliberately local, not tied to isRefetching — same fix as dashboard.tsx
  // and net-worth.tsx: a pull only ever sets this itself, so it can never
  // react to a background refetch of this query triggered elsewhere.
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
        <Text className="text-center text-critical">{error instanceof Error ? error.message : 'Přehled paliva se nepodařilo načíst'}</Text>
      </View>
    );
  }

  // API returns oldest-first (apps/web's FuelManager relies on that order) —
  // newest-first is what makes sense to read on mobile, so reverse here.
  const monthsNewestFirst: FuelMonthlyRow[] = [...data.overview.monthly].reverse();
  const { monthly, monthlyDiscount, unmatchedReceiptCount } = data.overview;
  const latestMonth = monthly.length > 0 ? monthly[monthly.length - 1] : null;

  // Same "purchase without receipt" signal as the web: the purchase total of the
  // latest month against whatever part of it is backed by an uploaded receipt.
  const latestMonthReceiptsTotal = latestMonth
    ? data.receipts.filter((receipt) => receipt.purchasedAt.slice(0, 7) === latestMonth.month).reduce((sum, receipt) => sum + Number(receipt.totalAfterDiscount), 0)
    : 0;
  const latestMonthGapCzk = latestMonth ? Math.max(0, Number(latestMonth.totalCzk) - latestMonthReceiptsTotal) : 0;

  const averageDiscountCzk =
    monthlyDiscount.length > 0 ? monthlyDiscount.reduce((sum, row) => sum + Number(row.discountCzk), 0) / monthlyDiscount.length : 0;

  return (
    <ScrollView
      ref={scrollRef}
      className="flex-1 bg-canvas"
      contentContainerClassName="gap-5 p-4"
      refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => void handlePullRefresh()} tintColor={colors.accent} />}
    >
      <View className="flex-row flex-wrap justify-between gap-y-3">
        <StatCard
          icon={WalletIcon}
          label="Odhadovaný zůstatek na kartě"
          value={formatMoney(data.overview.walletBalanceCzk)}
          detail={`${data.overview.topUpCount} dobití · ${data.overview.purchaseCount} nákupů`}
        />
        <StatCard
          icon={CalendarBlankIcon}
          label="Poslední měsíc"
          value={latestMonth ? formatMoney(latestMonth.totalCzk) : '—'}
          detail={latestMonth ? formatPeriod(latestMonth.month) : 'Zatím žádná data'}
        />
        <StatCard
          icon={TagIcon}
          label="Sleva díky Tankartě"
          value={formatMoney(data.overview.totalDiscountCzk)}
          detail={pluralizeReceipt(data.overview.receiptCount)}
          tone="positive"
        />
        <StatCard
          icon={WarningCircleIcon}
          label="Nespárované účtenky"
          value={String(unmatchedReceiptCount)}
          detail={unmatchedReceiptCount > 0 ? 'Vyžadují kontrolu' : 'Vše spárováno'}
          tone={unmatchedReceiptCount > 0 ? 'critical' : 'default'}
        />
      </View>

      {latestMonth && latestMonthGapCzk > 1 ? (
        <Notice
          tone="warning"
          title="Chybí účtenky"
          actions={
            <Button variant="secondary" onPress={() => receiptPickRef.current?.()}>
              Nahrát chybějící účtenky
            </Button>
          }
        >
          {`Za ${formatPeriod(latestMonth.month)} je z tankarta.cz útrata ${formatMoney(latestMonth.totalCzk)}, ale nahrané účtenky pokrývají jen ${formatMoney(String(latestMonthReceiptsTotal))}. Chybí tedy přibližně ${formatMoney(String(latestMonthGapCzk))} v nenahraných účtenkách.`}
        </Notice>
      ) : null}

      <View className="gap-2">
        <SectionTitle>Skutečná spotřeba podle měsíce</SectionTitle>
        {monthsNewestFirst.length === 0 ? (
          <Notice tone="info">Zatím nejsou nahrány žádné nákupy paliva.</Notice>
        ) : (
          monthsNewestFirst.map((row) => {
            const isOpen = expandedMonth === row.month;
            const missingCount = row.purchases.filter((p) => p.missingReceipt).length;
            return (
              <Animated.View key={row.month} layout={LinearTransition.duration(200)} className="overflow-hidden rounded-lg border border-line bg-surface">
                <Pressable
                  onPress={() => { setExpandedMonth(isOpen ? null : row.month); }}
                  accessibilityLabel={formatPeriod(row.month)}
                  accessibilityState={{ expanded: isOpen }}
                  className="flex-row items-center justify-between p-3 active:bg-surface-subtle"
                >
                  <View className="flex-1 pr-2">
                    <Text className="font-sans-medium capitalize text-ink">{formatPeriod(row.month)}</Text>
                    {missingCount > 0 ? (
                      <View className="mt-1 flex-row items-center gap-1 self-start">
                        <Badge tone="warning">{`${missingCount}× chybí účtenka`}</Badge>
                      </View>
                    ) : null}
                  </View>
                  <Text className="font-sans-medium text-ink">
                    {formatMoney(row.totalCzk)} · {LITERS.format(Number(row.liters))} l
                  </Text>
                  <ExpandChevronIcon open={isOpen} />
                </Pressable>
                {isOpen ? (
                  <Animated.View entering={FadeIn.duration(150)} exiting={FadeOut.duration(150)} className="border-t border-line bg-surface-subtle">
                    {row.purchases.length === 0 ? (
                      <Text className="p-3 text-sm text-ink-muted">Žádné nákupy.</Text>
                    ) : (
                      [...row.purchases].reverse().map((purchase, index) => (
                        <View
                          key={purchase.id}
                          className={`flex-row items-center justify-between p-3 ${index < row.purchases.length - 1 ? 'border-b border-line' : ''}`}
                        >
                          <View className="flex-1 pr-3">
                            <View className="flex-row items-center gap-1.5">
                              <Text className="text-sm text-ink" numberOfLines={1}>
                                {purchase.stationName}
                              </Text>
                              {purchase.missingReceipt ? <WarningCircleIcon color="#8a5a13" size={14} weight="fill" /> : null}
                            </View>
                            <Text className="text-xs text-ink-muted">
                              {formatDate(purchase.purchasedAt)} · {purchase.quantityLiters} l
                            </Text>
                          </View>
                          <Text className="text-sm font-sans-medium text-ink">{formatMoney(purchase.amountCzk)}</Text>
                        </View>
                      ))
                    )}
                  </Animated.View>
                ) : null}
              </Animated.View>
            );
          })
        )}
      </View>

      <View className="gap-2">
        <SectionTitle aside={monthlyDiscount.length > 0 ? `Průměr ${formatMoney(String(averageDiscountCzk))}/měsíc` : undefined}>Sleva podle měsíce</SectionTitle>
        {monthlyDiscount.length === 0 ? (
          <Notice tone="info">Zatím nejsou nahrány žádné účtenky.</Notice>
        ) : (
          <View className="rounded-lg border border-line bg-surface">
            {[...monthlyDiscount].reverse().map((row, index) => (
              <View key={row.month} className={`flex-row items-center justify-between p-3 ${index < monthlyDiscount.length - 1 ? 'border-b border-line' : ''}`}>
                <Text className="text-sm capitalize text-ink">{formatPeriod(row.month)}</Text>
                <Text className="text-sm font-sans-semibold text-ink">{formatMoney(row.discountCzk)}</Text>
              </View>
            ))}
          </View>
        )}
      </View>

      <SalesImport />
      <TopUpsImport />
      <ReceiptsImport pickRef={receiptPickRef} />

      <View className="gap-2">
        <SectionTitle>Nahrané účtenky</SectionTitle>
        {unmatchedReceiptCount > 0 ? (
          <Button variant="secondary" loading={rematch.isPending} onPress={() => rematch.mutate()}>
            Znovu spárovat nespárované
          </Button>
        ) : null}
        {rematch.isError ? <Text className="text-sm text-critical">{rematch.error.message}</Text> : null}
        {rematch.data ? (
          <Notice tone="info">
            {rematch.data.matched > 0
              ? `Spárováno ${rematch.data.matched} ${rematch.data.matched === 1 ? 'účtenka' : 'účtenek'}.`
              : 'Žádná účtenka se nespárovala — chybí odpovídající nákup (nahrajte Sales.xls, pokud jste to ještě neudělali).'}
            {rematch.data.stillUnmatched > 0 ? ` Zbývá ${rematch.data.stillUnmatched} nespárovaných.` : ''}
          </Notice>
        ) : null}
        {data.receipts.length === 0 ? (
          <Notice tone="info">Zatím nejsou nahrané žádné účtenky.</Notice>
        ) : (
          <View className="rounded-lg border border-line bg-surface">
            {data.receipts.map((receipt, index) => (
              <ListRow
                key={receipt.id}
                title={receipt.stationName ?? '—'}
                detail={`${dateTime(receipt.purchasedAt)} · sleva ${formatMoney(receipt.discountAmount)}`}
                amount={formatMoney(receipt.totalAfterDiscount)}
                status={<Badge tone={receipt.matched ? 'success' : 'warning'}>{receipt.matched ? 'Spárováno' : 'Čeká'}</Badge>}
                last={index === data.receipts.length - 1}
              />
            ))}
          </View>
        )}
      </View>
    </ScrollView>
  );
}
