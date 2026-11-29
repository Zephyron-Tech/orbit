import { ArrowDown, ArrowUp, Coins, PiggyBank, Receipt, TrendUp } from '@phosphor-icons/react/dist/ssr';
import Link from 'next/link';

import { MoneyValue } from '@/components/ui/money-value';
import { SectionHeader } from '@/components/ui/page-container';
import { formatMoney } from '@/lib/format-money';

export interface MonthSummaryData {
  historyMonths: number;
  income: { regular: string; oneTime: string; interest: string; other: string; total: string };
  expenses: { total: string; byCategory: { key: string | null; categoryId: string | null; name: string; amount: string; average: string | null }[] };
  invested: string;
  net: string;
  savingsRate: string | null;
  recurringSavingsRate: string | null;
}

/** Ignore differences under 15 % or 300 Kč: noise, not a change in habit. */
function averageDelta(amount: number, average: number): 'up' | 'down' | null {
  const difference = amount - average;
  if (Math.abs(difference) < 300 || (average > 0 && Math.abs(difference) / average < 0.15)) return null;
  return difference > 0 ? 'up' : 'down';
}

export function MonthSummary({ data, transactionPeriod }: { data: MonthSummaryData; transactionPeriod: string }): React.JSX.Element {
  const net = Number(data.net);
  const largest = Math.max(...data.expenses.byCategory.map((entry) => Number(entry.amount)), 1);
  const incomeParts = [
    { label: 'Pravidelné', value: data.income.regular },
    { label: 'Jednorázové', value: data.income.oneTime },
    { label: 'Úroky a odměny', value: data.income.interest },
    { label: 'Ostatní', value: data.income.other },
  ].filter((part) => Number(part.value) !== 0);

  return (
    <section aria-labelledby="month-summary" className="flex flex-col gap-3">
      <SectionHeader title="Měsíc v číslech" description="Kolik přišlo, kam to odešlo a kolik zůstalo. Převody mezi vlastními účty se nepočítají." />
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <div className="surface p-5">
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm font-medium text-ink-muted">Příjmy</p>
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-accent"><TrendUp size={19} weight="duotone" /></span>
          </div>
          <p className="money-value mt-4 text-2xl font-semibold tracking-[-0.04em]"><MoneyValue>{formatMoney(data.income.total)}</MoneyValue></p>
          <dl className="mt-3 grid gap-1 text-xs">
            {incomeParts.map((part) => (
              <div key={part.label} className="flex justify-between gap-3 text-ink-muted"><dt>{part.label}</dt><dd className="tabular font-medium text-ink"><MoneyValue>{formatMoney(part.value)}</MoneyValue></dd></div>
            ))}
          </dl>
        </div>
        <Link href={`/transactions?period=${transactionPeriod}`} className="surface block p-5 transition-colors hover:bg-surface-subtle">
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm font-medium text-ink-muted">Výdaje</p>
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-accent"><Receipt size={19} weight="duotone" /></span>
          </div>
          <p className="money-value mt-4 text-2xl font-semibold tracking-[-0.04em]"><MoneyValue>{formatMoney(data.expenses.total)}</MoneyValue></p>
          <p className="mt-3 text-xs leading-relaxed text-ink-muted">Vratky jsou odečtené od kategorie, do které patří.</p>
        </Link>
        <Link href="/portfolio" className="surface block p-5 transition-colors hover:bg-surface-subtle">
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm font-medium text-ink-muted">Investováno</p>
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-accent"><Coins size={19} weight="duotone" /></span>
          </div>
          <p className="money-value mt-4 text-2xl font-semibold tracking-[-0.04em]"><MoneyValue>{formatMoney(data.invested)}</MoneyValue></p>
          <p className="mt-3 text-xs leading-relaxed text-ink-muted">Převody z účtů na investiční účty, po odečtení výběrů.</p>
        </Link>
        <div className="surface p-5">
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm font-medium text-ink-muted">Zůstalo</p>
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-accent"><PiggyBank size={19} weight="duotone" /></span>
          </div>
          <p className={`money-value mt-4 text-2xl font-semibold tracking-[-0.04em] ${net < 0 ? 'text-critical' : 'text-positive'}`}><MoneyValue>{formatMoney(data.net)}</MoneyValue></p>
          <p className="mt-3 text-xs leading-relaxed text-ink-muted">
            {data.savingsRate === null ? 'Bez příjmů nelze spočítat podíl.' : `${data.savingsRate} % příjmů`}
            {data.recurringSavingsRate !== null && Number(data.income.oneTime) > 0 ? ` · bez jednorázových ${data.recurringSavingsRate} %` : ''}
          </p>
        </div>
      </div>

      {data.expenses.byCategory.length > 0 ? (
        <div className="surface overflow-hidden">
          <div className="hidden grid-cols-[minmax(0,1fr)_8rem_9rem] gap-6 border-b border-line px-4 py-2 text-[0.6875rem] font-semibold uppercase tracking-[0.06em] text-ink-muted sm:grid">
            <span>Kategorie</span><span className="text-right">Tento měsíc</span><span className="text-right">{data.historyMonths > 0 ? `Průměr ${data.historyMonths} m.` : 'Průměr'}</span>
          </div>
          <ol className="divide-y divide-line">
            {data.expenses.byCategory.map((entry) => {
              const amount = Number(entry.amount);
              const delta = entry.average === null ? null : averageDelta(amount, Number(entry.average));
              const href = entry.categoryId
                ? `/transactions?period=${transactionPeriod}&categoryId=${entry.categoryId}`
                : entry.key === null
                  ? `/transactions?period=${transactionPeriod}&uncategorized=1`
                  : `/transactions?period=${transactionPeriod}`;
              return (
                <li key={entry.key ?? 'none'}>
                  <Link href={href} className="grid gap-2 px-4 py-3 transition-colors hover:bg-surface-subtle sm:grid-cols-[minmax(0,1fr)_8rem_9rem] sm:items-center sm:gap-6">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold">{entry.name}</p>
                      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line"><span className={`block h-full rounded-full ${entry.key === null ? 'bg-warning' : 'bg-accent'}`} style={{ width: `${(amount / largest) * 100}%` }} /></div>
                    </div>
                    <span className="tabular text-sm font-medium sm:text-right"><MoneyValue>{formatMoney(entry.amount)}</MoneyValue></span>
                    <span className="flex items-center gap-1 text-xs text-ink-muted sm:justify-end">
                      {entry.average === null ? '—' : <MoneyValue>{formatMoney(entry.average)}</MoneyValue>}
                      {delta === 'up' ? <ArrowUp size={13} weight="bold" className="text-critical" aria-label="víc než obvykle" /> : null}
                      {delta === 'down' ? <ArrowDown size={13} weight="bold" className="text-positive" aria-label="míň než obvykle" /> : null}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}
    </section>
  );
}
