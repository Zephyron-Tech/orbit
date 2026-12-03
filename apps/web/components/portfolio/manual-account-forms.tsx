'use client';

import { PencilSimple } from '@phosphor-icons/react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';

import { AmountField } from '@/components/ui/amount-field';
import { DateField } from '@/components/ui/date-field';
import { MoneyValue } from '@/components/ui/money-value';
import { StatusNotice } from '@/components/ui/status';
import { recordPortfolioValueViaApi, setOpeningDepositViaApi } from '@/lib/api-client';

function formatMoney(value: string, currency: string): string {
  return new Intl.NumberFormat('cs-CZ', { style: 'currency', currency, maximumFractionDigits: 0 }).format(Number(value));
}

/** The account has no API: its current value is copied from the provider's app. */
export function ManualValueForm({ accountId, currency }: { accountId: string; currency: string }): React.JSX.Element {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [value, setValue] = useState('');
  const [day, setDay] = useState(() => new Date().toISOString().slice(0, 10));
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          const result = await recordPortfolioValueViaApi({ accountId, day, value: value.replace(',', '.') });
          if (!result.ok) {
            setError(result.error ?? 'Hodnotu se nepodařilo uložit');
            return;
          }
          setValue('');
          router.refresh();
        });
      }}
      className="flex flex-col gap-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="ui-label min-w-0">
          <span>Aktuální hodnota ({currency})</span>
          <AmountField value={value} onChange={setValue} disabled={isPending} required placeholder="11 000" className="px-3 py-2" />
        </label>
        <DateField label="Platná k datu" value={day} onValueChange={setDay} disabled={isPending} required />
      </div>
      {error ? <StatusNotice tone="danger">{error}</StatusNotice> : null}
      <div>
        <button type="submit" disabled={isPending || value === ''} className="ui-button ui-button-primary">
          {isPending ? 'Ukládám…' : 'Uložit hodnotu'}
        </button>
      </div>
    </form>
  );
}

/**
 * Cash paid in before Orbit has any record of it. Everything paid in later
 * comes from imported deposits and transfers on its own.
 */
export function OpeningDepositEditor({ accountId, currency, openingDeposit }: { accountId: string; currency: string; openingDeposit: string | null }): React.JSX.Element {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState(openingDeposit ?? '');
  const [error, setError] = useState<string | null>(null);

  const save = (next: string | null): void => {
    setError(null);
    startTransition(async () => {
      const result = await setOpeningDepositViaApi({ accountId, amount: next === null || next.trim() === '' ? null : next.replace(',', '.') });
      if (!result.ok) {
        setError(result.error ?? 'Počáteční vklad se nepodařilo uložit');
        return;
      }
      setEditing(false);
      router.refresh();
    });
  };

  if (!editing) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">Počáteční vklad</p>
          <p className="mt-0.5 text-xs text-ink-muted">
            {openingDeposit === null ? 'Nezadán. Doplňte, kolik jste vložili, než Orbit začal evidovat vklady.' : (
              <>
                <MoneyValue>{formatMoney(openingDeposit, currency)}</MoneyValue> vloženo před začátkem evidence
              </>
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setAmount(openingDeposit ?? '');
            setEditing(true);
          }}
          className="ui-button ui-button-secondary"
        >
          <PencilSimple aria-hidden size={16} />
          Upravit
        </button>
      </div>
    );
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save(amount);
      }}
      className="flex flex-col gap-3"
    >
      <label className="ui-label min-w-0 sm:max-w-xs">
        <span>Počáteční vklad ({currency})</span>
        <AmountField value={amount} onChange={setAmount} disabled={isPending} placeholder="10 000" className="px-3 py-2" />
        <span className="ui-helper">Vklady minus výběry před prvním vkladem, který Orbit zná. Pozdější vklady se načítají samy.</span>
      </label>
      {error ? <StatusNotice tone="danger">{error}</StatusNotice> : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={isPending} className="ui-button ui-button-primary">
          {isPending ? 'Ukládám…' : 'Uložit'}
        </button>
        <button type="button" onClick={() => setEditing(false)} disabled={isPending} className="ui-button ui-button-secondary">
          Zrušit
        </button>
        {openingDeposit !== null ? (
          <button type="button" onClick={() => save(null)} disabled={isPending} className="ui-button ui-button-secondary">
            Odebrat
          </button>
        ) : null}
      </div>
    </form>
  );
}
