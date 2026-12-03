'use client';

import { ArrowRight, Sparkle, X } from '@phosphor-icons/react';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';

import { BrandMark, type CalendarKind } from '@/components/calendar/brand-mark';
import { AmountField } from '@/components/ui/amount-field';
import { MoneyValue } from '@/components/ui/money-value';
import { SelectField } from '@/components/ui/select-field';
import {
  acceptRecurringSuggestionViaApi,
  dismissRecurringSuggestionViaApi,
  loadRecurringSuggestions,
  type RecurringSuggestion,
  type RecurringSuggestionKind,
  type RecurringSuggestionsResponse,
} from '@/lib/api-client';

const SNOOZE_KEY = 'orbit:recurring-prompt-snoozed-until';
const SNOOZE_MS = 12 * 60 * 60 * 1000;

const CZK = new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK', maximumFractionDigits: 0 });
const SHORT_DATE = new Intl.DateTimeFormat('cs-CZ', { day: 'numeric', month: 'numeric', timeZone: 'UTC' });

const COPY: Record<RecurringSuggestionKind, { found: string; question: string; accept: string; sign: string; tone: string }> = {
  EXPENSE: {
    found: 'Pravidelná platba',
    question: 'Přidat do fixních výdajů? Objeví se v kalendáři a přehled ji bude hlídat.',
    accept: 'Přidat do fixních výdajů',
    sign: '−',
    tone: 'from-[var(--surface-subtle)]',
  },
  INCOME: {
    found: 'Pravidelný příjem',
    question: 'Přidat mezi pravidelné příjmy? Objeví se v kalendáři a Orbit ho bude počítat jako příjem.',
    accept: 'Přidat do příjmů',
    sign: '+',
    tone: 'from-[var(--positive-soft)]',
  },
  SAVINGS: {
    found: 'Pravidelné spoření',
    question: 'Přidat jako pravidelné spoření? Objeví se v kalendáři a v plánování.',
    accept: 'Přidat do spoření',
    sign: '',
    tone: 'from-[var(--accent-soft)]',
  },
};

const CALENDAR_KIND: Record<RecurringSuggestionKind, CalendarKind> = { EXPENSE: 'EXPENSE', INCOME: 'INCOME', SAVINGS: 'INVESTMENT' };

function isSnoozed(): boolean {
  const until = Number(window.localStorage.getItem(SNOOZE_KEY) ?? 0);
  return Number.isFinite(until) && until > Date.now();
}

function toInputAmount(amount: string): string {
  const value = Number(amount);
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace('.', ',');
}

/**
 * Asks about each payment Orbit saw repeat, one at a time, over whatever page
 * is open: track it (with the name, amount and day editable first), say it
 * isn't regular, or come back to it later.
 */
export function RecurringPrompt(): React.JSX.Element | null {
  const router = useRouter();
  const pathname = usePathname();
  const [data, setData] = useState<RecurringSuggestionsResponse | null>(null);
  const [position, setPosition] = useState(0);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const refresh = (): void => {
      if (isSnoozed()) return;
      void loadRecurringSuggestions().then((result) => {
        if (!result || result.suggestions.length === 0) return;
        setData(result);
        setPosition(0);
        setOpen(true);
      });
    };
    refresh();
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  const snooze = useCallback((): void => {
    window.localStorage.setItem(SNOOZE_KEY, String(Date.now() + SNOOZE_MS));
    setOpen(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') snooze();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, snooze]);

  // The prompt follows the person around until answered; the sign-in screen is not part of the app.
  if (!open || !data || pathname.startsWith('/signin')) return null;
  const current = data.suggestions[position];
  if (!current) return null;

  const advance = (): void => {
    if (position + 1 < data.suggestions.length) setPosition(position + 1);
    else setOpen(false);
    router.refresh();
  };

  return (
    <div className="recurring-backdrop fixed inset-0 z-50 flex items-end justify-center bg-black/45 backdrop-blur-[2px] sm:items-center sm:p-4" role="presentation">
      <SuggestionCard
        key={current.id}
        suggestion={current}
        categories={data.categories}
        position={position}
        total={data.suggestions.length}
        onDone={advance}
        onLater={snooze}
      />
    </div>
  );
}

function SuggestionCard({
  suggestion,
  categories,
  position,
  total,
  onDone,
  onLater,
}: {
  suggestion: RecurringSuggestion;
  categories: { id: string; name: string }[];
  position: number;
  total: number;
  onDone: () => void;
  onLater: () => void;
}): React.JSX.Element {
  const copy = COPY[suggestion.kind];
  const [name, setName] = useState(suggestion.label);
  const [amount, setAmount] = useState(toInputAmount(suggestion.amount));
  const [dueDay, setDueDay] = useState(String(suggestion.dueDay));
  const [categoryId, setCategoryId] = useState(suggestion.categoryId ?? '');
  const [pending, setPending] = useState<'accept' | 'dismiss' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const route = suggestion.kind === 'SAVINGS' ? `${suggestion.accountName} → ${suggestion.targetAccountName ?? ''}` : suggestion.accountName;
  const day = Number(dueDay);
  const dayLabel = suggestion.dueDay === 31 ? 'poslední den v měsíci' : `kolem ${suggestion.dueDay}. dne v měsíci`;

  async function accept(): Promise<void> {
    const normalizedAmount = amount.replace(',', '.');
    if (!name.trim() || !(Number(normalizedAmount) > 0) || !Number.isInteger(day) || day < 1 || day > 31) {
      setError('Doplňte název, kladnou částku a den 1–31.');
      return;
    }
    setPending('accept');
    setError(null);
    const result = await acceptRecurringSuggestionViaApi(suggestion.id, {
      name: name.trim(),
      amount: normalizedAmount,
      dueDay: day,
      categoryId: suggestion.kind === 'EXPENSE' && categoryId ? categoryId : null,
    });
    setPending(null);
    if (result.ok) onDone();
    else setError(result.error ?? 'Platbu se nepodařilo přidat');
  }

  async function dismiss(): Promise<void> {
    setPending('dismiss');
    setError(null);
    const result = await dismissRecurringSuggestionViaApi(suggestion.id);
    setPending(null);
    if (result.ok) onDone();
    else setError(result.error ?? 'Návrh se nepodařilo odmítnout');
  }

  return (
    <section
      role="dialog"
      aria-modal="true"
      aria-labelledby="recurring-prompt-title"
      className="recurring-card surface relative max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-b-none rounded-t-2xl shadow-2xl sm:rounded-2xl"
    >
      <div className={`bg-gradient-to-b ${copy.tone} to-transparent px-5 pb-5 pt-4 sm:px-6`}>
        <div className="flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-surface px-2.5 py-1 text-xs font-semibold text-accent ring-1 ring-[var(--line)]">
            <Sparkle size={13} weight="fill" aria-hidden="true" />
            Orbit našel: {copy.found.toLowerCase()}
          </span>
          <div className="flex items-center gap-1">
            {total > 1 ? <span className="text-xs tabular-nums text-ink-muted">{position + 1} z {total}</span> : null}
            <button type="button" onClick={onLater} className="ui-button ui-button-ghost size-9 p-0" aria-label="Zeptat se později">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="mt-5 flex items-center gap-4">
          <BrandMark brand={suggestion.brand} icon={suggestion.icon} kind={CALENDAR_KIND[suggestion.kind]} title={suggestion.label} size={60} className="shadow-sm" />
          <div className="min-w-0">
            <h2 id="recurring-prompt-title" className="truncate text-xl font-semibold tracking-[-0.02em]">{suggestion.label}</h2>
            <p className="mt-0.5 truncate text-sm text-ink-muted">{route} · {dayLabel}</p>
          </div>
        </div>

        <p className={`mt-4 text-3xl font-semibold tabular-nums tracking-[-0.03em] ${suggestion.kind === 'INCOME' ? 'text-positive' : ''}`}>
          <MoneyValue>{copy.sign}{CZK.format(Number(suggestion.amount))}</MoneyValue>
          <span className="ml-2 text-sm font-medium tracking-normal text-ink-muted">měsíčně</span>
        </p>

        <ol className="mt-3 flex flex-wrap gap-1.5" aria-label="Kdy platba proběhla">
          {[...suggestion.occurrences].reverse().map((item) => (
            <li key={item.id} className="rounded-md bg-surface px-2 py-1 text-xs tabular-nums text-ink-muted ring-1 ring-[var(--line)]">
              {SHORT_DATE.format(new Date(`${item.date}T00:00:00Z`))} · <MoneyValue>{CZK.format(Number(item.amount))}</MoneyValue>
            </li>
          ))}
        </ol>
      </div>

      <div className="border-t border-line px-5 py-5 sm:px-6">
        <p className="text-sm leading-relaxed">{copy.question}</p>

        <div className="mt-4 grid grid-cols-[minmax(0,1fr)_5.5rem] gap-3 sm:grid-cols-[minmax(0,1fr)_8.5rem_5.5rem]">
          <label className="ui-label col-span-2 min-w-0 sm:col-span-1">
            <span>Název</span>
            <input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} disabled={pending !== null} className="px-3 py-2" />
          </label>
          <label className="ui-label">
            <span>Částka</span>
            <AmountField value={amount} onChange={setAmount} decimalSeparator="," disabled={pending !== null} className="px-3 py-2" />
          </label>
          <label className="ui-label">
            <span>Den</span>
            <input value={dueDay} onChange={(event) => setDueDay(event.target.value.replace(/\D/g, '').slice(0, 2))} inputMode="numeric" disabled={pending !== null} className="px-3 py-2 tabular-nums" />
          </label>
        </div>

        {suggestion.kind === 'EXPENSE' ? (
          <SelectField
            label="Kategorie"
            value={categoryId}
            onValueChange={setCategoryId}
            options={[{ value: '', label: 'Bez kategorie' }, ...categories.map((category) => ({ value: category.id, label: category.name }))]}
            disabled={pending !== null}
            className="mt-3"
          />
        ) : null}

        {error ? <p className="mt-3 text-sm text-critical" role="alert">{error}</p> : null}

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
          <button type="button" onClick={() => void dismiss()} disabled={pending !== null} className="ui-button ui-button-secondary">
            {pending === 'dismiss' ? 'Ukládám…' : 'Není pravidelné'}
          </button>
          <button type="button" onClick={onLater} disabled={pending !== null} className="ui-button ui-button-ghost sm:mr-auto">
            Později
          </button>
          <button type="button" onClick={() => void accept()} disabled={pending !== null} className="ui-button ui-button-primary" autoFocus>
            {pending === 'accept' ? 'Přidávám…' : copy.accept}
            {pending === 'accept' ? null : <ArrowRight size={16} weight="bold" aria-hidden="true" />}
          </button>
        </div>
      </div>
    </section>
  );
}
