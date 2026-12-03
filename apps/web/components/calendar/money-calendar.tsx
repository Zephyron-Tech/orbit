'use client';

import { CalendarBlank, CaretLeft, CaretRight, Check, WarningCircle } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { BrandMark, type CalendarIcon, type CalendarKind } from '@/components/calendar/brand-mark';
import { MoneyValue } from '@/components/ui/money-value';
import { apiClient } from '@/lib/api-client';

export type CalendarStatus = 'DONE' | 'LATE' | 'DUE' | 'UPCOMING' | 'SCHEDULED';

export interface CalendarEvent {
  id: string;
  kind: CalendarKind;
  title: string;
  subtitle: string | null;
  brand: string | null;
  icon: CalendarIcon;
  date: string;
  expectedAmount: string;
  actualAmount: string | null;
  actualDate: string | null;
  status: CalendarStatus;
  cadence: 'MONTHLY' | 'SEMI_ANNUAL' | 'ANNUAL';
}

interface KindTotal {
  expected: string;
  done: string;
  count: number;
  doneCount: number;
}

export interface CalendarMonthData {
  month: string;
  today: string;
  events: CalendarEvent[];
  totals: Record<CalendarKind, KindTotal>;
}

const CZK = new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK', maximumFractionDigits: 0 });
const COMPACT = new Intl.NumberFormat('cs-CZ', { notation: 'compact', maximumFractionDigits: 1 });
const MONTH_TITLE = new Intl.DateTimeFormat('cs-CZ', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const DAY_TITLE = new Intl.DateTimeFormat('cs-CZ', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const SHORT_DATE = new Intl.DateTimeFormat('cs-CZ', { day: 'numeric', month: 'numeric', timeZone: 'UTC' });
const WEEKDAYS = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'];
const DAY_MS = 86_400_000;

const KIND_LABEL: Record<CalendarKind, string> = { INCOME: 'Příjem', EXPENSE: 'Výdaj', INVESTMENT: 'Investice', INSURANCE: 'Pojištění' };
const KIND_DOT: Record<CalendarKind, string> = { INCOME: 'bg-positive', EXPENSE: 'bg-ink-faint', INVESTMENT: 'bg-accent', INSURANCE: 'bg-warning' };

function utc(iso: string): Date {
  return new Date(`${iso}T00:00:00Z`);
}

function shiftMonth(month: string, delta: number): string {
  const [year, value] = month.split('-').map(Number) as [number, number];
  const date = new Date(Date.UTC(year, value - 1 + delta, 1));
  return date.toISOString().slice(0, 7);
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Money in for income, out for everything else — the sign the person thinks in. */
function signedAmount(event: CalendarEvent): string {
  const amount = Number(event.actualAmount ?? event.expectedAmount);
  return `${event.kind === 'INCOME' ? '+' : '−'}${CZK.format(amount)}`;
}

function statusText(event: CalendarEvent, today: string): string {
  const days = Math.round((utc(event.date).getTime() - utc(today).getTime()) / DAY_MS);
  switch (event.status) {
    case 'DONE': {
      const verb = event.kind === 'INCOME' ? 'Přišlo' : event.kind === 'INVESTMENT' ? 'Odesláno' : 'Zaplaceno';
      return `${verb} ${SHORT_DATE.format(utc(event.actualDate ?? event.date))}`;
    }
    case 'LATE':
      return event.kind === 'INCOME' ? 'Zatím nepřišlo' : event.kind === 'INVESTMENT' ? 'Vklad zatím neodešel' : 'Po splatnosti';
    case 'SCHEDULED':
      return 'Platba se nespárovala';
    default:
      if (days === 0) return 'Dnes';
      if (days === 1) return 'Zítra';
      if (days > 1 && days < 5) return `Za ${days} dny`;
      return `Za ${days} dní`;
  }
}

/** One month grid, Monday first, padded with the neighbouring months' days. */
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

/**
 * Recurring money on a month grid: salary, contributions, subscriptions,
 * rent, investment orders and insurance, each with its own logo and whether it
 * already went through. Moving between months keeps the loaded ones, so going
 * back and forth is instant.
 */
export function MoneyCalendar({ initial }: { initial: CalendarMonthData }): React.JSX.Element {
  const cache = useRef(new Map<string, CalendarMonthData>([[initial.month, initial]]));
  const [data, setData] = useState(initial);
  const [direction, setDirection] = useState<'next' | 'prev' | 'none'>('none');
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchMonth = useCallback(async (month: string): Promise<CalendarMonthData | null> => {
    const cached = cache.current.get(month);
    if (cached) return cached;
    const response = await apiClient().calendar.$get({ query: { month } });
    if (!response.ok) return null;
    const body = (await response.json()) as CalendarMonthData;
    cache.current.set(month, body);
    return body;
  }, []);

  // Neighbours load in the background so the arrows never wait.
  useEffect(() => {
    void fetchMonth(shiftMonth(data.month, 1)).catch(() => null);
    void fetchMonth(shiftMonth(data.month, -1)).catch(() => null);
  }, [data.month, fetchMonth]);

  const goTo = useCallback(
    async (month: string) => {
      if (month === data.month) return;
      setDirection(month > data.month ? 'next' : 'prev');
      setLoading(!cache.current.has(month));
      setError(null);
      try {
        const next = await fetchMonth(month);
        if (!next) throw new Error('load');
        setData(next);
        setSelected(null);
        window.history.replaceState(null, '', `?month=${month}`);
      } catch {
        setError('Měsíc se nepodařilo načíst.');
      } finally {
        setLoading(false);
      }
    },
    [data.month, fetchMonth],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === 'ArrowLeft') void goTo(shiftMonth(data.month, -1));
      if (event.key === 'ArrowRight') void goTo(shiftMonth(data.month, 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [data.month, goTo]);

  const byDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const event of data.events) map.set(event.date, [...(map.get(event.date) ?? []), event]);
    return map;
  }, [data.events]);

  const grid = useMemo(() => buildGrid(data.month), [data.month]);
  const currentMonth = data.today.slice(0, 7);
  const title = capitalize(MONTH_TITLE.format(utc(`${data.month}-01`)));
  const outgoing = Number(data.totals.EXPENSE.expected) + Number(data.totals.INSURANCE.expected);
  const outgoingDone = Number(data.totals.EXPENSE.done) + Number(data.totals.INSURANCE.done);
  const free = Number(data.totals.INCOME.expected) - outgoing - Number(data.totals.INVESTMENT.expected);
  const agenda = selected ? (byDay.get(selected) ?? []) : data.events;
  const late = data.events.filter((event) => event.status === 'LATE');

  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Souhrn měsíce" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <TotalCard label="Příjmy" tone="positive" expected={Number(data.totals.INCOME.expected)} done={Number(data.totals.INCOME.done)} detail={`${data.totals.INCOME.doneCount} z ${data.totals.INCOME.count} přišlo`} />
        <TotalCard label="Fixní výdaje" tone="default" expected={outgoing} done={outgoingDone} detail={`${data.totals.EXPENSE.doneCount + data.totals.INSURANCE.doneCount} z ${data.totals.EXPENSE.count + data.totals.INSURANCE.count} zaplaceno`} />
        <TotalCard label="Investice" tone="accent" expected={Number(data.totals.INVESTMENT.expected)} done={Number(data.totals.INVESTMENT.done)} detail={`${data.totals.INVESTMENT.doneCount} z ${data.totals.INVESTMENT.count} odesláno`} />
        <div className="surface min-w-0 p-4">
          <p className="text-xs font-medium text-ink-muted">Zbyde po pravidelných platbách</p>
          <p className={`money-value mt-1 text-[clamp(1.1rem,4.5vw,1.25rem)] font-semibold tracking-[-0.035em] ${free < 0 ? 'text-critical' : 'text-ink'}`}>
            <MoneyValue>{CZK.format(free)}</MoneyValue>
          </p>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">Příjmy minus fixní výdaje a investice</p>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <section aria-label={`Kalendář ${title}`} className="surface overflow-hidden">
          <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
            <h2 className="text-lg font-semibold tracking-[-0.02em]">{title}</h2>
            <div className="flex items-center gap-1">
              {data.month !== currentMonth ? (
                <button type="button" onClick={() => void goTo(currentMonth)} className="ui-button ui-button-ghost min-h-9 px-3 text-sm">
                  Dnes
                </button>
              ) : null}
              <button type="button" aria-label="Předchozí měsíc" onClick={() => void goTo(shiftMonth(data.month, -1))} className="ui-button ui-button-ghost size-9 p-0">
                <CaretLeft size={18} />
              </button>
              <button type="button" aria-label="Další měsíc" onClick={() => void goTo(shiftMonth(data.month, 1))} className="ui-button ui-button-ghost size-9 p-0">
                <CaretRight size={18} />
              </button>
            </div>
          </header>

          <div className="grid grid-cols-7 border-b border-line bg-surface-subtle/60 text-center text-[0.6875rem] font-semibold uppercase tracking-[0.06em] text-ink-muted">
            {WEEKDAYS.map((day) => (
              <span key={day} className="py-2">
                {day}
              </span>
            ))}
          </div>

          <div key={data.month} className={`calendar-grid grid grid-cols-7 ${loading ? 'opacity-60' : ''}`} data-direction={direction}>
            {grid.map((cell, index) => {
              const events = cell.inMonth ? (byDay.get(cell.iso) ?? []) : [];
              const isToday = cell.inMonth && cell.iso === data.today;
              const isSelected = cell.iso === selected;
              const weekend = index % 7 >= 5;
              const income = events.filter((event) => event.kind === 'INCOME').reduce((sum, event) => sum + Number(event.actualAmount ?? event.expectedAmount), 0);
              const out = events.filter((event) => event.kind !== 'INCOME').reduce((sum, event) => sum + Number(event.actualAmount ?? event.expectedAmount), 0);
              const hasLate = events.some((event) => event.status === 'LATE');
              return (
                <button
                  key={cell.iso}
                  type="button"
                  disabled={!cell.inMonth}
                  onClick={() => setSelected(isSelected ? null : cell.iso)}
                  aria-pressed={isSelected}
                  aria-label={`${DAY_TITLE.format(utc(cell.iso))}${events.length ? `, ${events.length} ${events.length === 1 ? 'platba' : events.length < 5 ? 'platby' : 'plateb'}` : ''}`}
                  className={`group relative flex min-h-16 min-w-0 flex-col gap-1 overflow-hidden border-b border-r border-line p-1.5 text-left transition-colors duration-150 sm:min-h-[6.75rem] sm:p-2 lg:min-h-[7.75rem] [&:nth-child(7n)]:border-r-0 ${
                    cell.inMonth ? 'hover:bg-surface-subtle' : 'cursor-default'
                  } ${weekend && cell.inMonth ? 'bg-surface-subtle/35' : ''} ${isSelected ? 'bg-[var(--accent-soft)] hover:bg-[var(--accent-soft)]' : ''}`}
                >
                  <span className="flex items-center justify-between">
                    <span
                      className={`tabular inline-flex size-6 items-center justify-center rounded-full text-xs font-semibold ${
                        isToday ? 'bg-accent text-[var(--accent-foreground)]' : cell.inMonth ? 'text-ink' : 'text-ink-faint/50'
                      }`}
                    >
                      {Number(cell.iso.slice(8))}
                    </span>
                    {hasLate ? <WarningCircle size={14} weight="fill" className="text-critical" aria-hidden /> : null}
                  </span>
                  {events.length ? (
                    <>
                      <span className="flex flex-wrap items-center gap-0.5 lg:hidden">
                        {events.slice(0, 3).map((event) => (
                          <span key={event.id} className="relative">
                            <BrandMark brand={event.brand} icon={event.icon} kind={event.kind} title={event.title} size={20} />
                            <StatusPip status={event.status} />
                          </span>
                        ))}
                        {events.length > 3 ? <span className="text-[0.625rem] font-semibold text-ink-muted">+{events.length - 3}</span> : null}
                      </span>
                      <span className="hidden w-full min-w-0 flex-col gap-1 lg:flex">
                        {events.slice(0, 3).map((event) => (
                          <span key={event.id} title={`${event.title} · ${signedAmount(event)}`} className="flex min-w-0 items-center gap-1.5 transition-transform duration-200 group-hover:translate-x-px">
                            <span className="relative">
                              <BrandMark brand={event.brand} icon={event.icon} kind={event.kind} title={event.title} size={22} />
                              <StatusPip status={event.status} />
                            </span>
                            <span className={`min-w-0 truncate text-[0.6875rem] font-medium leading-tight ${event.status === 'DONE' ? 'text-ink-muted' : 'text-ink'}`}>{event.title}</span>
                          </span>
                        ))}
                        {events.length > 3 ? <span className="pl-0.5 text-[0.625rem] font-semibold text-ink-muted">+{events.length - 3} další</span> : null}
                      </span>
                      <span className="mt-auto hidden flex-wrap gap-x-1.5 text-[0.6875rem] font-semibold leading-tight sm:flex">
                        {income > 0 ? <MoneyValue className="money-value text-positive">+{COMPACT.format(income)}</MoneyValue> : null}
                        {out > 0 ? <MoneyValue className="money-value text-ink-muted">−{COMPACT.format(out)}</MoneyValue> : null}
                      </span>
                    </>
                  ) : null}
                </button>
              );
            })}
          </div>

          <footer className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3 text-xs text-ink-muted sm:px-5">
            {(Object.keys(KIND_LABEL) as CalendarKind[]).map((kind) => (
              <span key={kind} className="inline-flex items-center gap-1.5">
                <span className={`size-2 rounded-full ${KIND_DOT[kind]}`} aria-hidden />
                {KIND_LABEL[kind]}
              </span>
            ))}
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-flex size-3 items-center justify-center rounded-full bg-positive text-[var(--surface)]">
                <Check size={8} weight="bold" />
              </span>
              Hotovo
            </span>
            <span className="ml-auto hidden sm:inline">Šipky ← → přepínají měsíce</span>
          </footer>
        </section>

        <section aria-label="Platby" className="surface flex flex-col overflow-hidden lg:sticky lg:top-6">
          <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
            <div className="min-w-0">
              <h2 className="truncate font-semibold">{selected ? capitalize(DAY_TITLE.format(utc(selected))) : `Celý ${MONTH_TITLE.format(utc(`${data.month}-01`)).split(' ')[0]}`}</h2>
              <p className="text-xs text-ink-muted">
                {agenda.length === 0 ? 'Žádná pravidelná platba' : `${agenda.length} ${agenda.length === 1 ? 'platba' : agenda.length < 5 ? 'platby' : 'plateb'}`}
                {late.length && !selected ? ` · ${late.length} po termínu` : ''}
              </p>
            </div>
            {selected ? (
              <button type="button" onClick={() => setSelected(null)} className="ui-button ui-button-ghost min-h-9 shrink-0 px-3 text-sm">
                Celý měsíc
              </button>
            ) : null}
          </header>
          {error ? <p className="px-4 py-3 text-sm text-critical">{error}</p> : null}
          {agenda.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-sm text-ink-muted">
              <CalendarBlank size={28} weight="duotone" aria-hidden />
              {selected ? 'V tento den nic pravidelného neodchází ani nepřichází.' : 'Tento měsíc nemá žádné pravidelné platby.'}
            </div>
          ) : (
            <ol key={`${data.month}-${selected ?? 'all'}`} className="agenda-list divide-y divide-line lg:max-h-[min(70vh,44rem)] lg:overflow-y-auto">
              {agenda.map((event, index) => {
                const showDate = !selected && (index === 0 || agenda[index - 1]?.date !== event.date);
                return (
                  <li key={event.id} style={{ animationDelay: `${Math.min(index, 12) * 18}ms` }}>
                    {showDate ? (
                      <p className={`px-4 pb-1 pt-3 text-[0.6875rem] font-semibold uppercase tracking-[0.06em] ${event.date === data.today ? 'text-accent' : 'text-ink-muted'}`}>
                        {event.date === data.today ? 'Dnes · ' : ''}
                        {DAY_TITLE.format(utc(event.date))}
                      </p>
                    ) : null}
                    <AgendaRow event={event} today={data.today} />
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}

function StatusPip({ status }: { status: CalendarStatus }): React.JSX.Element | null {
  if (status === 'DONE') {
    return (
      <span className="absolute -bottom-0.5 -right-0.5 inline-flex size-2.5 items-center justify-center rounded-full bg-positive ring-2 ring-[var(--surface)]" aria-hidden>
        <Check size={6} weight="bold" className="text-[var(--surface)]" />
      </span>
    );
  }
  if (status === 'LATE') return <span className="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full bg-critical ring-2 ring-[var(--surface)]" aria-hidden />;
  if (status === 'DUE') return <span className="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full bg-warning ring-2 ring-[var(--surface)]" aria-hidden />;
  return null;
}

function AgendaRow({ event, today }: { event: CalendarEvent; today: string }): React.JSX.Element {
  const tone =
    event.status === 'DONE' ? 'text-positive' : event.status === 'LATE' ? 'text-critical' : event.status === 'DUE' ? 'text-warning' : 'text-ink-muted';
  const differs = event.actualAmount !== null && Math.abs(Number(event.actualAmount) - Number(event.expectedAmount)) >= 1;
  return (
    <div className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-surface-subtle">
      <span className="relative">
        <BrandMark brand={event.brand} icon={event.icon} kind={event.kind} title={event.title} size={38} />
        <StatusPip status={event.status} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{event.title}</p>
        <p className="truncate text-xs text-ink-muted">
          <span className={tone}>{statusText(event, today)}</span>
          {event.subtitle ? ` · ${event.subtitle}` : ''}
        </p>
      </div>
      <div className="shrink-0 text-right">
        <p className={`money-value text-sm font-semibold ${event.kind === 'INCOME' ? 'text-positive' : 'text-ink'}`}>
          <MoneyValue>{signedAmount(event)}</MoneyValue>
        </p>
        {differs ? (
          <p className="money-value text-[0.6875rem] text-ink-muted">
            čekáno <MoneyValue>{CZK.format(Number(event.expectedAmount))}</MoneyValue>
          </p>
        ) : event.cadence !== 'MONTHLY' ? (
          <p className="text-[0.6875rem] text-ink-muted">{event.cadence === 'ANNUAL' ? 'ročně' : 'pololetně'}</p>
        ) : null}
      </div>
    </div>
  );
}

function TotalCard({ label, tone, expected, done, detail }: { label: string; tone: 'positive' | 'accent' | 'default'; expected: number; done: number; detail: string }): React.JSX.Element {
  const progress = expected > 0 ? Math.min(100, (done / expected) * 100) : 0;
  const bar = tone === 'positive' ? 'bg-positive' : tone === 'accent' ? 'bg-accent' : 'bg-ink-muted';
  return (
    <div className="surface min-w-0 p-4">
      <p className="text-xs font-medium text-ink-muted">{label}</p>
      <p className="money-value mt-1 text-[clamp(1.1rem,4.5vw,1.25rem)] font-semibold tracking-[-0.035em]">
        <MoneyValue>{CZK.format(expected)}</MoneyValue>
      </p>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-subtle" aria-hidden>
        <div className={`h-full rounded-full ${bar} transition-[width] duration-500 ease-out`} style={{ width: `${progress}%` }} />
      </div>
      <p className="mt-1.5 text-xs text-ink-muted">
        {detail}
        {done > 0 && done < expected ? (
          <>
            {' · '}
            <MoneyValue>{CZK.format(done)}</MoneyValue>
          </>
        ) : null}
      </p>
    </div>
  );
}
