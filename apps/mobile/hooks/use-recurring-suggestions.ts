import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiClient, UnauthorizedError } from '../lib/api-client';
import type { RecurringSuggestionsResponse } from '../lib/response-types';

const SUGGESTIONS_KEY = ['recurring-suggestions'];

interface JsonLikeResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}

async function ensureOk(response: JsonLikeResponse, fallbackError: string): Promise<void> {
  if (response.status === 401) throw new UnauthorizedError();
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? fallbackError);
  }
}

export interface AcceptSuggestionInput {
  id: string;
  name: string;
  amount: string;
  dueDay: number;
  categoryId: string | null;
}

/** Payments Orbit saw repeat and wants a yes or no on. */
export function useRecurringSuggestions(enabled: boolean) {
  return useQuery({
    queryKey: SUGGESTIONS_KEY,
    enabled,
    queryFn: async (): Promise<RecurringSuggestionsResponse> => {
      const response = await apiClient['recurring-suggestions'].$get();
      await ensureOk(response, 'Návrhy se nepodařilo načíst');
      return (await response.json()) as RecurringSuggestionsResponse;
    },
  });
}

function invalidateTracked(queryClient: ReturnType<typeof useQueryClient>): void {
  for (const key of [SUGGESTIONS_KEY, ['calendar'], ['dashboard'], ['planning']]) void queryClient.invalidateQueries({ queryKey: key });
}

export function useAcceptSuggestion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...input }: AcceptSuggestionInput): Promise<void> => {
      // The route reads its body by hand, so the RPC type has no `json` key; see use-planning.ts.
      const requestOptions = { param: { id }, json: input };
      await ensureOk(await apiClient['recurring-suggestions'][':id'].accept.$post(requestOptions), 'Platbu se nepodařilo přidat');
    },
    onSuccess: () => invalidateTracked(queryClient),
  });
}

export function useDismissSuggestion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string): Promise<void> => {
      await ensureOk(await apiClient['recurring-suggestions'][':id'].dismiss.$post({ param: { id } }), 'Návrh se nepodařilo odmítnout');
    },
    onSuccess: () => invalidateTracked(queryClient),
  });
}
