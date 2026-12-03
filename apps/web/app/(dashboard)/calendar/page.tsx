import { headers } from 'next/headers';

import { MoneyCalendar, type CalendarMonthData } from '@/components/calendar/money-calendar';
import { PageHeader, PageShell } from '@/components/ui/page-container';
import { StatusNotice } from '@/components/ui/status';
import { apiClient } from '@/lib/api-client';

export const dynamic = 'force-dynamic';

export default async function CalendarPage({ searchParams }: { searchParams: Promise<{ month?: string }> }): Promise<React.JSX.Element> {
  const { month } = await searchParams;
  const cookie = (await headers()).get('cookie') ?? undefined;
  const response = await apiClient(cookie).calendar.$get({ query: month && /^\d{4}-\d{2}$/.test(month) ? { month } : {} });

  return (
    <PageShell>
      <PageHeader title="Kalendář" description="Pravidelné příjmy, předplatná, nájem, investice a pojistky. Co už proběhlo a co teprve přijde." />
      {response.ok ? (
        <MoneyCalendar initial={(await response.json()) as CalendarMonthData} />
      ) : (
        <StatusNotice title="Kalendář se nepodařilo načíst" tone="danger">
          Zkuste stránku obnovit.
        </StatusNotice>
      )}
    </PageShell>
  );
}
