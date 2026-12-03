import { useScrollToTop } from 'expo-router';
import { CalendarBlankIcon, CaretLeftIcon, CaretRightIcon, CheckIcon } from 'phosphor-react-native';
import { useMemo, useRef, useState } from 'react';
import { RefreshControl, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { FadeIn, FadeInLeft, FadeInRight } from 'react-native-reanimated';

import { BrandMark } from '../../components/brand-mark';
import { Pressable } from '../../components/pressable';
import { SkeletonCard } from '../../components/skeleton';
import { shiftMonth, useCalendar } from '../../hooks/use-calendar';
import { formatMoney } from '../../lib/format-money';
import { haptics } from '../../lib/haptics';
import type { CalendarEvent, CalendarResponse, CalendarStatus } from '../../lib/response-types';
import { themeColors, useTheme } from '../../lib/theme';

const WEEKDAYS = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'];
const DAY_MS = 86_400_000;
const MONTH_TITLE = new Intl.DateTimeFormat('cs-CZ', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const DAY_TITLE = new Intl.DateTimeFormat('cs-CZ', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const SHORT_DATE = new Intl.DateTimeFormat('cs-CZ', { day: 'numeric', month: 'numeric', timeZone: 'UTC' });
const H_PADDING = 16;

function utc(iso: string): Date {
  return new Date(`${iso}T00:00:00Z`);
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function todayMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

function signedAmount(event: CalendarEvent): string {
  return `${event.kind === 'INCOME' ? '+' : '−'}${formatMoney(event.actualAmount ?? event.expectedAmount, 'CZK')}`;
}

function statusText(event: CalendarEvent, today: string): string {
  const days = Math.round((utc(event.date).getTime() - utc(today).getTime()) / DAY_MS);
  switch (event.status) {
    case 'DONE':
      return `${event.kind === 'INCOME' ? 'Přišlo' : event.kind === 'INVESTMENT' ? 'Odesláno' : 'Zaplaceno'} ${SHORT_DATE.format(utc(event.actualDate ?? event.date))}`;
    case 'LATE':
      return event.kind === 'INCOME' ? 'Zatím nepřišlo' : event.kind === 'INVESTMENT' ? 'Vklad zatím neodešel' : 'Po splatnosti';
    case 'SCHEDULED':
      return 'Platba se nespárovala';
    default:
      if (days === 0) return 'Dnes';
      if (days === 1) return 'Zítra';
      return days > 1 && days < 5 ? `Za ${days} dny` : `Za ${days} dní`;
  }
}

function buildGrid(month: string): { iso: string; inMonth: boolean }[] {
  const first = utc(`${month}-01`);
  const lead = (first.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const cells = Math.ceil((lead + daysInMonth) / 7) * 7;
  return Array.from({ length: cells }, (_, index) => {
    const date = new Date(first.getTime() + (index - lead) * DAY_MS);
    return { iso: date.toISOString().slice(0, 10), inMonth: index >= lead && index < lead + daysInMonth };
  });
}

function StatusPip({ status, size = 10 }: { status: CalendarStatus; size?: number }): React.JSX.Element | null {
  const { scheme } = useTheme();
  const palette = themeColors(scheme);
  const color = status === 'DONE' ? palette.positive : status === 'LATE' ? palette.critical : status === 'DUE' ? palette.warning : null;
  if (!color) return null;
  return (
    <View
      style={{ position: 'absolute', right: -2, bottom: -2, width: size, height: size, borderRadius: size, backgroundColor: color, borderWidth: 1.5, borderColor: palette.surface }}
      className="items-center justify-center"
    >
      {status === 'DONE' ? <CheckIcon color={palette.surface} size={size - 4} weight="bold" /> : null}
    </View>
  );
}

/**
 * Recurring money on a month grid: salary, contributions, subscriptions, rent,
 * investment orders and insurance with their logos. Swipe or tap the arrows to
 * move between months; tap a day to see just its payments.
 */
export default function CalendarScreen(): React.JSX.Element {
  const scrollRef = useRef<ScrollView>(null);
  useScrollToTop(scrollRef);
  const [month, setMonth] = useState(todayMonth);
  const [direction, setDirection] = useState<'next' | 'prev' | 'none'>('none');
  const [selected, setSelected] = useState<string | null>(null);
  const query = useCalendar(month);
  const { width } = useWindowDimensions();
  const { scheme } = useTheme();
  const palette = themeColors(scheme);

  const go = (delta: number): void => {
    haptics.toggle();
    setDirection(delta > 0 ? 'next' : 'prev');
    setSelected(null);
    setMonth((current) => shiftMonth(current, delta));
  };

  const swipe = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetX([-24, 24])
    .failOffsetY([-14, 14])
    .onEnd((event) => {
      if (Math.abs(event.translationX) > 60) go(event.translationX < 0 ? 1 : -1);
    });

  const showing = query.data;

  return (
    <ScrollView
      ref={scrollRef}
      className="flex-1 bg-canvas"
      contentContainerStyle={{ padding: H_PADDING, gap: 16, paddingBottom: 32 }}
      refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} tintColor={palette.accent} />}
    >
      {!showing ? (
        query.isError ? (
          <View className="items-center gap-2 rounded-2xl border border-line bg-surface p-8">
            <Text className="font-sans-semibold text-ink">Kalendář se nepodařilo načíst</Text>
            <Pressable onPress={() => void query.refetch()} accessibilityLabel="Zkusit znovu" className="rounded-lg bg-accent px-4 py-2">
              <Text className="font-sans-medium text-accent-foreground">Zkusit znovu</Text>
            </Pressable>
          </View>
        ) : (
          <>
            <SkeletonCard />
            <SkeletonCard />
          </>
        )
      ) : (
        <>
          <Totals data={showing} />
          <GestureDetector gesture={swipe}>
            <View className="overflow-hidden rounded-2xl border border-line bg-surface">
              <View className="flex-row items-center justify-between border-b border-line px-3 py-2.5">
                <Pressable onPress={() => go(-1)} accessibilityLabel="Předchozí měsíc" className="size-10 items-center justify-center rounded-full active:bg-surface-subtle">
                  <CaretLeftIcon color={palette.ink} size={18} />
                </Pressable>
                <Pressable
                  onPress={() => {
                    if (month === todayMonth()) return;
                    setDirection(month < todayMonth() ? 'next' : 'prev');
                    setSelected(null);
                    setMonth(todayMonth());
                  }}
                  accessibilityLabel="Přejít na tento měsíc"
                  className="items-center"
                >
                  <Text className="font-sans-semibold text-lg text-ink">{capitalize(MONTH_TITLE.format(utc(`${month}-01`)))}</Text>
                  {month !== todayMonth() ? <Text className="text-xs text-accent">Zpět na dnešek</Text> : null}
                </Pressable>
                <Pressable onPress={() => go(1)} accessibilityLabel="Další měsíc" className="size-10 items-center justify-center rounded-full active:bg-surface-subtle">
                  <CaretRightIcon color={palette.ink} size={18} />
                </Pressable>
              </View>
              <View className="flex-row border-b border-line bg-surface-subtle">
                {WEEKDAYS.map((day) => (
                  <Text key={day} className="flex-1 py-1.5 text-center font-sans-semibold text-[10px] uppercase text-ink-muted">
                    {day}
                  </Text>
                ))}
              </View>
              <Animated.View
                key={showing.month}
                entering={(direction === 'next' ? FadeInRight : direction === 'prev' ? FadeInLeft : FadeIn).duration(240)}
                style={{ opacity: query.isPlaceholderData ? 0.55 : 1 }}
              >
                <MonthGrid data={showing} cellWidth={(width - H_PADDING * 2 - 2) / 7} selected={selected} onSelect={(iso) => { haptics.tapLight(); setSelected((current) => (current === iso ? null : iso)); }} />
              </Animated.View>
            </View>
          </GestureDetector>
          <Agenda data={showing} selected={selected} onClear={() => setSelected(null)} />
        </>
      )}
    </ScrollView>
  );
}

function Totals({ data }: { data: CalendarResponse }): React.JSX.Element {
  const outgoing = Number(data.totals.EXPENSE.expected) + Number(data.totals.INSURANCE.expected);
  const outgoingDone = Number(data.totals.EXPENSE.done) + Number(data.totals.INSURANCE.done);
  const free = Number(data.totals.INCOME.expected) - outgoing - Number(data.totals.INVESTMENT.expected);
  return (
    <View className="gap-3">
      <View className="flex-row gap-3">
        <TotalCard label="Příjmy" expected={Number(data.totals.INCOME.expected)} done={Number(data.totals.INCOME.done)} bar="bg-positive" />
        <TotalCard label="Fixní výdaje" expected={outgoing} done={outgoingDone} bar="bg-ink-muted" />
      </View>
      <View className="flex-row gap-3">
        <TotalCard label="Investice" expected={Number(data.totals.INVESTMENT.expected)} done={Number(data.totals.INVESTMENT.done)} bar="bg-accent" />
        <View className="flex-1 rounded-2xl border border-line bg-surface p-4">
          <Text className="text-xs text-ink-muted">Zbyde</Text>
          <Text className={`font-sans-semibold mt-1 text-lg ${free < 0 ? 'text-critical' : 'text-ink'}`}>{formatMoney(String(free), 'CZK')}</Text>
          <Text className="mt-1.5 text-[11px] text-ink-muted">po fixních platbách a investicích</Text>
        </View>
      </View>
    </View>
  );
}

function TotalCard({ label, expected, done, bar }: { label: string; expected: number; done: number; bar: string }): React.JSX.Element {
  const progress = expected > 0 ? Math.min(100, (done / expected) * 100) : 0;
  return (
    <View className="flex-1 rounded-2xl border border-line bg-surface p-4">
      <Text className="text-xs text-ink-muted">{label}</Text>
      <Text className="font-sans-semibold mt-1 text-lg text-ink">{formatMoney(String(expected), 'CZK')}</Text>
      <View className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-subtle">
        <View className={`h-full rounded-full ${bar}`} style={{ width: `${progress}%` }} />
      </View>
      <Text className="mt-1.5 text-[11px] text-ink-muted">{done > 0 ? `hotovo ${formatMoney(String(done), 'CZK')}` : 'zatím nic'}</Text>
    </View>
  );
}

function MonthGrid({ data, cellWidth, selected, onSelect }: { data: CalendarResponse; cellWidth: number; selected: string | null; onSelect: (iso: string) => void }): React.JSX.Element {
  const byDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const event of data.events) map.set(event.date, [...(map.get(event.date) ?? []), event]);
    return map;
  }, [data.events]);
  const grid = useMemo(() => buildGrid(data.month), [data.month]);
  const logo = Math.min(18, Math.floor((cellWidth - 10) / 2));

  return (
    <View className="flex-row flex-wrap">
      {grid.map((cell, index) => {
        const events = cell.inMonth ? (byDay.get(cell.iso) ?? []) : [];
        const isToday = cell.inMonth && cell.iso === data.today;
        const isSelected = cell.iso === selected;
        const weekend = index % 7 >= 5;
        return (
          <Pressable
            key={cell.iso}
            disabled={!cell.inMonth}
            onPress={() => onSelect(cell.iso)}
            accessibilityLabel={`${DAY_TITLE.format(utc(cell.iso))}${events.length ? `, ${events.length} plateb` : ''}`}
            accessibilityState={{ selected: isSelected }}
            style={{ width: cellWidth, minHeight: cellWidth * 1.15 }}
            className={`items-center gap-1 border-b border-r border-line pb-1.5 pt-1 ${isSelected ? 'bg-accent-soft' : weekend && cell.inMonth ? 'bg-surface-subtle/40' : ''}`}
          >
            <View className={`size-6 items-center justify-center rounded-full ${isToday ? 'bg-accent' : ''}`}>
              <Text className={`font-sans-semibold text-xs ${isToday ? 'text-accent-foreground' : cell.inMonth ? 'text-ink' : 'text-ink-faint opacity-40'}`}>{Number(cell.iso.slice(8))}</Text>
            </View>
            {events.length ? (
              <View className="flex-row flex-wrap justify-center" style={{ gap: 2, maxWidth: cellWidth - 6 }}>
                {events.slice(0, events.length > 4 ? 3 : 4).map((event) => (
                  <View key={event.id}>
                    <BrandMark brand={event.brand} icon={event.icon} kind={event.kind} title={event.title} size={logo} />
                    <StatusPip status={event.status} size={8} />
                  </View>
                ))}
                {events.length > 4 ? (
                  <View style={{ width: logo, height: logo }} className="items-center justify-center rounded-md bg-surface-subtle">
                    <Text className="font-sans-semibold text-[9px] text-ink-muted">+{events.length - 3}</Text>
                  </View>
                ) : null}
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

function Agenda({ data, selected, onClear }: { data: CalendarResponse; selected: string | null; onClear: () => void }): React.JSX.Element {
  const events = selected ? data.events.filter((event) => event.date === selected) : data.events;
  const title = selected ? capitalize(DAY_TITLE.format(utc(selected))) : `Celý ${MONTH_TITLE.format(utc(`${data.month}-01`)).split(' ')[0]}`;
  const { scheme } = useTheme();
  const palette = themeColors(scheme);

  return (
    <View className="overflow-hidden rounded-2xl border border-line bg-surface">
      <View className="flex-row items-center justify-between border-b border-line px-4 py-3">
        <View className="flex-1">
          <Text className="font-sans-semibold text-base text-ink">{title}</Text>
          <Text className="text-xs text-ink-muted">{events.length === 0 ? 'Žádná pravidelná platba' : `${events.length} ${events.length === 1 ? 'platba' : events.length < 5 ? 'platby' : 'plateb'}`}</Text>
        </View>
        {selected ? (
          <Pressable onPress={onClear} accessibilityLabel="Zobrazit celý měsíc" className="rounded-full border border-line px-3 py-1.5 active:bg-surface-subtle">
            <Text className="font-sans-medium text-xs text-accent">Celý měsíc</Text>
          </Pressable>
        ) : null}
      </View>
      {events.length === 0 ? (
        <View className="items-center gap-2 px-4 py-8">
          <CalendarBlankIcon color={palette['ink-muted']} size={26} weight="duotone" />
          <Text className="text-center text-sm text-ink-muted">{selected ? 'V tento den nic pravidelného neodchází ani nepřichází.' : 'Tento měsíc nemá žádné pravidelné platby.'}</Text>
        </View>
      ) : (
        events.map((event, index) => {
          const showDate = !selected && (index === 0 || events[index - 1]?.date !== event.date);
          return (
            <Animated.View key={`${selected ?? 'all'}-${event.id}`} entering={FadeIn.duration(200).delay(Math.min(index, 10) * 20)}>
              {showDate ? (
                <Text className={`px-4 pb-1 pt-3 font-sans-semibold text-[11px] uppercase ${event.date === data.today ? 'text-accent' : 'text-ink-muted'}`}>
                  {event.date === data.today ? 'Dnes · ' : ''}
                  {DAY_TITLE.format(utc(event.date))}
                </Text>
              ) : null}
              <AgendaRow event={event} today={data.today} />
            </Animated.View>
          );
        })
      )}
    </View>
  );
}

function AgendaRow({ event, today }: { event: CalendarEvent; today: string }): React.JSX.Element {
  const tone = event.status === 'DONE' ? 'text-positive' : event.status === 'LATE' ? 'text-critical' : event.status === 'DUE' ? 'text-warning' : 'text-ink-muted';
  const differs = event.actualAmount !== null && Math.abs(Number(event.actualAmount) - Number(event.expectedAmount)) >= 1;
  return (
    <View className="flex-row items-center gap-3 px-4 py-2.5">
      <View>
        <BrandMark brand={event.brand} icon={event.icon} kind={event.kind} title={event.title} size={40} />
        <StatusPip status={event.status} size={14} />
      </View>
      <View className="flex-1">
        <Text numberOfLines={1} className="font-sans-semibold text-sm text-ink">
          {event.title}
        </Text>
        <Text numberOfLines={1} className="text-xs text-ink-muted">
          <Text className={tone}>{statusText(event, today)}</Text>
          {event.subtitle ? ` · ${event.subtitle}` : ''}
        </Text>
      </View>
      <View className="items-end">
        <Text className={`font-sans-semibold text-sm ${event.kind === 'INCOME' ? 'text-positive' : 'text-ink'}`}>{signedAmount(event)}</Text>
        {differs ? (
          <Text className="text-[11px] text-ink-muted">čekáno {formatMoney(event.expectedAmount, 'CZK')}</Text>
        ) : event.cadence !== 'MONTHLY' ? (
          <Text className="text-[11px] text-ink-muted">{event.cadence === 'ANNUAL' ? 'ročně' : 'pololetně'}</Text>
        ) : null}
      </View>
    </View>
  );
}

