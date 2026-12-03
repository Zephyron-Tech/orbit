import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { apiClient, UnauthorizedError } from '../lib/api-client';
import type { CalendarResponse } from '../lib/response-types';

const CALENDAR_KEY = ['calendar'];

async function fetchCalendar(month: string): Promise<CalendarResponse> {
  const response = await apiClient.calendar.$get({ query: { month } });
  if (response.status === 401) throw new UnauthorizedError();
  if (!response.ok) throw new Error('Kalendář se nepodařilo načíst');
  return (await response.json()) as CalendarResponse;
}

export function shiftMonth(month: string, delta: number): string {
  const [year, value] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, value - 1 + delta, 1)).toISOString().slice(0, 7);
}

/** One month of the money calendar; the neighbours load in the background so swiping never waits. */
export function useCalendar(month: string) {
  const queryClient = useQueryClient();

  useEffect(() => {
    for (const neighbour of [shiftMonth(month, -1), shiftMonth(month, 1)]) {
      void queryClient.prefetchQuery({ queryKey: [...CALENDAR_KEY, neighbour], queryFn: () => fetchCalendar(neighbour) });
    }
  }, [month, queryClient]);

  return useQuery({ queryKey: [...CALENDAR_KEY, month], queryFn: () => fetchCalendar(month), placeholderData: keepPreviousData });
}
