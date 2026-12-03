import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { apiClient, UnauthorizedError } from '../lib/api-client';
import type { PortfolioResponse } from '../lib/response-types';

const PORTFOLIO_KEY = ['portfolio'];

interface JsonLikeResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}

async function unwrap<T>(response: JsonLikeResponse, fallbackError: string): Promise<T> {
  if (response.status === 401) throw new UnauthorizedError();
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? fallbackError);
  }
  return response.json() as Promise<T>;
}

export function usePortfolio(accountId: string | null) {
  return useQuery({
    queryKey: [...PORTFOLIO_KEY, accountId],
    // Switching account keeps the previous one on screen (and the switcher
    // with it) until the new one arrives, instead of swapping to a skeleton.
    placeholderData: keepPreviousData,
    queryFn: () => fetchPortfolio(accountId),
  });
}

function fetchPortfolio(accountId: string | null): Promise<PortfolioResponse> {
  return apiClient.portfolio.$get({ query: { accountId: accountId ?? '' } }).then((response) => unwrap<PortfolioResponse>(response, 'Portfolio se nepodařilo načíst'));
}

/** Loads every other account in the background, so switching tabs is instant. */
export function usePrefetchPortfolioAccounts(accountIds: readonly string[]): void {
  const queryClient = useQueryClient();
  const key = accountIds.join(',');

  useEffect(() => {
    for (const id of key.split(',').filter(Boolean)) {
      void queryClient.prefetchQuery({ queryKey: [...PORTFOLIO_KEY, id], queryFn: () => fetchPortfolio(id) });
    }
  }, [key, queryClient]);
}

/** Cash paid into a hand-kept account before Orbit has any record of it; null clears it. */
export function useSetOpeningDeposit() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { accountId: string; amount: string | null }) =>
      apiClient.portfolio['opening-deposit'].$post({ json: input }).then((response) => unwrap<{ ok: true }>(response, 'Počáteční vklad se nepodařilo uložit')),
    onSuccess: async () => {
      await Promise.all([queryClient.invalidateQueries({ queryKey: PORTFOLIO_KEY }), queryClient.invalidateQueries({ queryKey: ['dashboard'] })]);
    },
  });
}

/** Portu has no API: the current portfolio value is typed in by hand. */
export function useRecordPortfolioValue() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { accountId: string; day: string; value: string; deposited?: string }) =>
      apiClient.portfolio.value.$post({ json: input }).then((response) => unwrap<{ ok: true }>(response, 'Hodnotu se nepodařilo uložit')),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: PORTFOLIO_KEY }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['net-worth'] }),
      ]);
    },
  });
}

export function useRefreshPortfolio() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => apiClient.portfolio.refresh.$post().then((response) => unwrap<{ ok: true; capturedAt: string }>(response, 'Synchronizace selhala')),
    // Awaited (React Query holds the mutation "pending" through onSuccess)
    // so the button's own spinner covers the whole refresh — otherwise it
    // clears the instant the POST resolves, and the query's own background
    // refetch spinner (RefreshControl) kicks in right after, reading as
    // two sequential loads for one tap.
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: PORTFOLIO_KEY }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['net-worth'] }),
      ]);
    },
  });
}
