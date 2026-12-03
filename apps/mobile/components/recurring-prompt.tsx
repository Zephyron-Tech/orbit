import { SparkleIcon, XIcon } from 'phosphor-react-native';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAcceptSuggestion, useDismissSuggestion, useRecurringSuggestions } from '../hooks/use-recurring-suggestions';
import { formatMoney } from '../lib/format-money';
import { haptics } from '../lib/haptics';
import type { CalendarKind, RecurringSuggestion, RecurringSuggestionKind } from '../lib/response-types';
import { themeColors, useTheme } from '../lib/theme';
import { BrandMark } from './brand-mark';
import { Button } from './button';
import { TextField } from './text-field';

const SNOOZE_MS = 12 * 60 * 60 * 1000;
/** "Později" holds for the app session; a restart after 12 h asks again. */
let snoozedUntil = 0;

const COPY: Record<RecurringSuggestionKind, { found: string; question: string; accept: string; sign: string }> = {
  EXPENSE: { found: 'pravidelná platba', question: 'Přidat do fixních výdajů? Objeví se v kalendáři a přehled ji bude hlídat.', accept: 'Přidat do fixních výdajů', sign: '−' },
  INCOME: { found: 'pravidelný příjem', question: 'Přidat mezi pravidelné příjmy? Objeví se v kalendáři a Orbit ho bude počítat jako příjem.', accept: 'Přidat do příjmů', sign: '+' },
  SAVINGS: { found: 'pravidelné spoření', question: 'Přidat jako pravidelné spoření? Objeví se v kalendáři a v plánování.', accept: 'Přidat do spoření', sign: '' },
};

const CALENDAR_KIND: Record<RecurringSuggestionKind, CalendarKind> = { EXPENSE: 'EXPENSE', INCOME: 'INCOME', SAVINGS: 'INVESTMENT' };

function shortDate(iso: string): string {
  const [, month, day] = iso.split('-').map(Number);
  return `${day}. ${month}.`;
}

function toInputAmount(amount: string): string {
  const value = Number(amount);
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace('.', ',');
}

/**
 * Asks about each payment Orbit saw repeat, as a sheet over whatever tab is
 * open: track it (name, amount and day editable first), say it isn't
 * regular, or come back to it later.
 */
export function RecurringPrompt(): React.JSX.Element | null {
  const [snoozed, setSnoozed] = useState(() => snoozedUntil > Date.now());
  const { data } = useRecurringSuggestions(!snoozed);
  // Answered cards leave at once, before the refetched list arrives.
  const [answered, setAnswered] = useState<string[]>([]);

  const suggestions = (data?.suggestions ?? []).filter((suggestion) => !answered.includes(suggestion.id));
  const current = suggestions[0];
  const visible = !snoozed && current !== undefined;

  const later = (): void => {
    snoozedUntil = Date.now() + SNOOZE_MS;
    setSnoozed(true);
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={later} statusBarTranslucent>
      {current ? (
        <SuggestionSheet
          key={current.id}
          suggestion={current}
          categories={data?.categories ?? []}
          remaining={suggestions.length}
          onLater={later}
          onDone={() => setAnswered((ids) => [...ids, current.id])}
        />
      ) : null}
    </Modal>
  );
}

function SuggestionSheet({
  suggestion,
  categories,
  remaining,
  onLater,
  onDone,
}: {
  suggestion: RecurringSuggestion;
  categories: { id: string; name: string }[];
  remaining: number;
  onLater: () => void;
  onDone: () => void;
}): React.JSX.Element {
  const { scheme } = useTheme();
  const palette = themeColors(scheme);
  const insets = useSafeAreaInsets();
  const copy = COPY[suggestion.kind];
  const accept = useAcceptSuggestion();
  const dismiss = useDismissSuggestion();
  const [name, setName] = useState(suggestion.label);
  const [amount, setAmount] = useState(toInputAmount(suggestion.amount));
  const [dueDay, setDueDay] = useState(String(suggestion.dueDay));
  const [categoryId, setCategoryId] = useState(suggestion.categoryId ?? '');
  const [error, setError] = useState<string | null>(null);
  const pending = accept.isPending || dismiss.isPending;

  useEffect(() => {
    haptics.notifySuccess();
  }, []);

  const route = suggestion.kind === 'SAVINGS' ? `${suggestion.accountName} → ${suggestion.targetAccountName ?? ''}` : suggestion.accountName;
  const dayLabel = suggestion.dueDay === 31 ? 'poslední den v měsíci' : `kolem ${suggestion.dueDay}. dne`;

  const submit = (): void => {
    const normalizedAmount = amount.replace(/\s/g, '').replace(',', '.');
    const day = Number(dueDay);
    if (!name.trim() || !(Number(normalizedAmount) > 0) || !/^\d+(\.\d{1,2})?$/.test(normalizedAmount) || !Number.isInteger(day) || day < 1 || day > 31) {
      setError('Doplňte název, kladnou částku a den 1–31.');
      haptics.notifyError();
      return;
    }
    setError(null);
    accept.mutate(
      { id: suggestion.id, name: name.trim(), amount: normalizedAmount, dueDay: day, categoryId: suggestion.kind === 'EXPENSE' && categoryId ? categoryId : null },
      {
        onSuccess: () => {
          haptics.notifySuccess();
          onDone();
        },
        onError: (mutationError) => setError(mutationError.message),
      },
    );
  };

  const reject = (): void => {
    setError(null);
    dismiss.mutate(suggestion.id, { onSuccess: onDone, onError: (mutationError) => setError(mutationError.message) });
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 justify-end" style={{ backgroundColor: 'rgba(0,0,0,0.45)' }}>
      <Pressable className="flex-1" onPress={onLater} accessibilityLabel="Zeptat se později" />
      <View className="max-h-[92%] rounded-t-3xl bg-surface" style={{ paddingBottom: Math.max(insets.bottom, 16) }}>
        <ScrollView keyboardShouldPersistTaps="handled" bounces={false}>
          <View className="items-center pt-2">
            <View className="h-1 w-10 rounded-full" style={{ backgroundColor: palette.line }} />
          </View>

          <View className="px-5 pt-3">
            <View className="flex-row items-center justify-between">
              <View className="flex-row items-center gap-1.5 rounded-full border border-line px-2.5 py-1">
                <SparkleIcon size={13} weight="fill" color={palette.accent} />
                <Text className="font-sans-semibold text-xs text-accent">Orbit našel: {copy.found}</Text>
              </View>
              <View className="flex-row items-center gap-2">
                {remaining > 1 ? <Text className="text-xs text-ink-muted">ještě {remaining - 1}</Text> : null}
                <Pressable onPress={onLater} hitSlop={12} accessibilityRole="button" accessibilityLabel="Zeptat se později">
                  <XIcon size={20} color={palette['ink-muted']} />
                </Pressable>
              </View>
            </View>

            <View className="mt-5 flex-row items-center gap-4">
              <BrandMark brand={suggestion.brand} icon={suggestion.icon} kind={CALENDAR_KIND[suggestion.kind]} title={suggestion.label} size={56} />
              <View className="flex-1">
                <Text className="font-sans-semibold text-xl text-ink" numberOfLines={1}>{suggestion.label}</Text>
                <Text className="mt-0.5 text-sm text-ink-muted" numberOfLines={1}>{route} · {dayLabel}</Text>
              </View>
            </View>

            <View className="mt-4 flex-row items-baseline gap-2">
              <Text className={`font-sans-semibold text-3xl ${suggestion.kind === 'INCOME' ? 'text-positive' : 'text-ink'}`} style={{ fontVariant: ['tabular-nums'] }}>
                {copy.sign}{formatMoney(suggestion.amount)}
              </Text>
              <Text className="text-sm text-ink-muted">měsíčně</Text>
            </View>

            <View className="mt-3 flex-row flex-wrap gap-1.5">
              {[...suggestion.occurrences].reverse().map((item) => (
                <View key={item.id} className="rounded-md border border-line px-2 py-1">
                  <Text className="text-xs text-ink-muted" style={{ fontVariant: ['tabular-nums'] }}>{shortDate(item.date)} · {formatMoney(item.amount)}</Text>
                </View>
              ))}
            </View>
          </View>

          <View className="mt-5 gap-3 border-t border-line px-5 pt-4">
            <Text className="text-sm leading-5 text-ink">{copy.question}</Text>

            <View>
              <Text className="font-sans-medium mb-1 text-xs text-ink-muted">Název</Text>
              <TextField value={name} onChangeText={setName} maxLength={80} editable={!pending} returnKeyType="next" />
            </View>
            <View className="flex-row gap-3">
              <View className="flex-1">
                <Text className="font-sans-medium mb-1 text-xs text-ink-muted">Částka</Text>
                <TextField variant="money" value={amount} onChangeText={setAmount} editable={!pending} />
              </View>
              <View className="w-24">
                <Text className="font-sans-medium mb-1 text-xs text-ink-muted">Den</Text>
                <TextField variant="integer" value={dueDay} onChangeText={(value) => setDueDay(value.replace(/\D/g, '').slice(0, 2))} editable={!pending} />
              </View>
            </View>

            {suggestion.kind === 'EXPENSE' ? (
              <View>
                <Text className="font-sans-medium mb-1 text-xs text-ink-muted">Kategorie</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-2">
                  {[{ id: '', name: 'Bez kategorie' }, ...categories].map((category) => (
                    <Pressable
                      key={category.id}
                      onPress={() => {
                        haptics.toggle();
                        setCategoryId(category.id);
                      }}
                      className={`rounded-full border px-3 py-1.5 ${categoryId === category.id ? 'border-accent bg-accent-soft' : 'border-line bg-surface'}`}
                    >
                      <Text className={categoryId === category.id ? 'font-sans-medium text-accent' : 'text-ink-muted'}>{category.name}</Text>
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            ) : null}

            {error ? <Text className="text-sm text-critical">{error}</Text> : null}

            <View className="mt-1 gap-2">
              <Button onPress={submit} loading={accept.isPending} disabled={pending}>{copy.accept}</Button>
              <View className="flex-row gap-2">
                <Button variant="secondary" onPress={reject} loading={dismiss.isPending} disabled={pending} className="flex-1">Není pravidelné</Button>
                <Button variant="ghost" onPress={onLater} disabled={pending} className="flex-1">Později</Button>
              </View>
            </View>
          </View>
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  );
}
