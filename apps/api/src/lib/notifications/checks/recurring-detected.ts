import { scanRecurringSuggestions } from '@orbit-api/lib/finance/recurring-suggestions-service';
import { NotificationType } from '@orbit-api/lib/generated/prisma/enums';

import { notifyEligibleUsersBatch } from '../notify';
import { pluralizeCs } from '../pluralize';

const KIND_LABEL = { INCOME: 'Pravidelný příjem', EXPENSE: 'Pravidelná platba', SAVINGS: 'Pravidelné spoření' } as const;

function czk(amount: number): string {
  return `${Math.round(amount).toLocaleString('cs-CZ')} Kč`;
}

/** Scans for new repeating payments and asks once about each. */
export async function checkRecurringDetected(now: Date): Promise<number> {
  const { created } = await scanRecurringSuggestions(now);

  return notifyEligibleUsersBatch(
    NotificationType.RECURRING_DETECTED,
    created.map((suggestion) => ({
      dedupeKey: suggestion.id,
      title: `${KIND_LABEL[suggestion.kind]}?`,
      body: `${suggestion.label} — ${czk(suggestion.amount)} kolem ${suggestion.dueDay}. dne v měsíci. Mám to sledovat?`,
      data: { type: 'recurring-detected', suggestionId: suggestion.id },
    })),
    (entities) => ({
      title: 'Nové pravidelné platby',
      body: `Orbit našel ${entities.length} ${pluralizeCs(entities.length, 'opakující se platbu', 'opakující se platby', 'opakujících se plateb')}. Mám je sledovat?`,
      data: { type: 'recurring-detected' },
    }),
  );
}
