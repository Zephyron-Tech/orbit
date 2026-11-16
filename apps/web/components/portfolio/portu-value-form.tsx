'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';

import { AmountField } from '@/components/ui/amount-field';
import { DateField } from '@/components/ui/date-field';
import { StatusNotice } from '@/components/ui/status';
import { recordPortfolioValueViaApi } from '@/lib/api-client';

/** Portu has no API, so the current portfolio value is typed in from its app. */
/** Hand-kept brokerage value. `askDeposited` is for accounts with no CSV import (Portu derives deposits itself). */
export function PortuValueForm({ accountId, currency, askDeposited = false }: { accountId: string; currency: string; askDeposited?: boolean }): React.JSX.Element {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [value, setValue] = useState('');
  const [deposited, setDeposited] = useState('');
  const [day, setDay] = useState(() => new Date().toISOString().slice(0, 10));
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          const result = await recordPortfolioValueViaApi({
            accountId,
            day,
            value: value.replace(',', '.'),
            ...(askDeposited && deposited ? { deposited: deposited.replace(',', '.') } : {}),
          });
          if (!result.ok) {
            setError(result.error ?? 'Hodnotu se nepodařilo uložit');
            return;
          }
          setValue('');
          router.refresh();
        });
      }}
      className="surface flex flex-col gap-4 p-4 sm:p-5"
    >
      <div>
        <h3 className="font-semibold">Zadat aktuální hodnotu</h3>
        <p className="mt-1 text-xs leading-relaxed text-ink-muted">
          Účet nemá API. Opište celkovou hodnotu portfolia z aplikace. Výnos Orbit spočítá jako hodnotu minus vklady, takže vklad sám zisk nezvýší.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="ui-label min-w-0">
          <span>Hodnota portfolia ({currency})</span>
          <AmountField value={value} onChange={setValue} disabled={isPending} required placeholder="11 000" className="px-3 py-2" />
        </label>
        {askDeposited ? (
          <label className="ui-label min-w-0">
            <span>Vloženo celkem ({currency})</span>
            <AmountField value={deposited} onChange={setDeposited} disabled={isPending} required placeholder="100" className="px-3 py-2" />
            <span className="ui-helper">Součet všech vkladů minus výběrů. Orbit z toho spočítá skutečný zisk.</span>
          </label>
        ) : null}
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
