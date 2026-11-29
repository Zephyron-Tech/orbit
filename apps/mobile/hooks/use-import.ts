import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { API_URL, apiClient, UnauthorizedError } from '../lib/api-client';
import { getAccessToken } from '../lib/auth-storage';
import type { ImportBatchesResponse, ImportRowPreview } from '../lib/response-types';

const BATCHES_KEY = ['import-batches'];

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

export function useImportBatches() {
  return useQuery({
    queryKey: BATCHES_KEY,
    queryFn: () => apiClient.import.batches.$get().then((response) => unwrap<ImportBatchesResponse>(response, 'Přehled importů se nepodařilo načíst')),
  });
}

function invalidateAfterImport(queryClient: ReturnType<typeof useQueryClient>): void {
  void queryClient.invalidateQueries({ queryKey: BATCHES_KEY });
  void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  void queryClient.invalidateQueries({ queryKey: ['net-worth'] });
  void queryClient.invalidateQueries({ queryKey: ['transactions'] });
  void queryClient.invalidateQueries({ queryKey: ['fuel'] });
}

export type PickedFile = { uri: string; name: string; mimeType: string };

function toRnFile(file: PickedFile): Blob {
  // React Native's FormData accepts a `{ uri, name, type }` object in place
  // of a web `File`/`Blob` — RN's own documented shape, cast past
  // FormData's DOM-typed `.append` the same way use-insurance.ts does.
  return { uri: file.uri, name: file.name, type: file.mimeType } as unknown as Blob;
}

async function multipartPost(path: string, form: FormData): Promise<unknown> {
  const accessToken = getAccessToken();
  const response = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { 'X-Client': 'mobile', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
    body: form,
  });
  const body = await response.json().catch(() => null);
  if (response.status === 401) throw new UnauthorizedError();
  if (!response.ok) throw new Error((body as { error?: string } | null)?.error ?? 'Import se nezdařil');
  return body;
}

export interface CsvImportSummary {
  dryRun: boolean;
  rowCount: number;
  inserted: number;
  needsAnchor: boolean;
  preview: ImportRowPreview[];
  [key: string]: unknown;
}

/**
 * CSV import genuinely supports a two-step dry-run/commit flow (the API's
 * `dryRun` field, not invented here) — the screen calls this once with
 * `dryRun: true` for a preview, then again with `dryRun: false` to commit.
 * `closingBalance` is only meaningful (and only sent) when the preview's
 * `needsAnchor` came back true — the API accepts it as an optional form
 * field regardless, so it's safe to always pass whatever's typed in.
 */
export function useImportCsv() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      accountId,
      file,
      dryRun,
      closingBalance,
    }: {
      accountId: string;
      file: PickedFile;
      dryRun: boolean;
      closingBalance?: string;
    }) => {
      const form = new FormData();
      form.append('accountId', accountId);
      form.append('dryRun', String(dryRun));
      if (closingBalance) form.append('closingBalance', closingBalance);
      form.append('file', toRnFile(file));
      return multipartPost('/import/csv', form) as Promise<CsvImportSummary>;
    },
    onSuccess: (_result, variables) => {
      if (!variables.dryRun) invalidateAfterImport(queryClient);
    },
  });
}

export interface FuelPurchasePreview {
  purchasedAt: string;
  stationName: string;
  product: string;
  quantityLiters: string;
  amountCzk: string;
  duplicate: boolean;
}

export interface FuelTopUpPreview {
  toppedUpAt: string;
  method: string;
  station: string;
  amountCzk: string;
  duplicate: boolean;
}

interface FuelXlsImportSummary<Row> {
  batchId: string | null;
  dryRun: boolean;
  rowCount: number;
  inserted: number;
  skipped: number;
  failed: number;
  preview: Row[];
  failures: { rowNumber: number; reason: string }[];
}

export type FuelImportSummary = FuelXlsImportSummary<FuelPurchasePreview>;
export type FuelTopUpImportSummary = FuelXlsImportSummary<FuelTopUpPreview>;

export type FuelReceiptUploadResult =
  | {
      ok: true;
      filename: string;
      dryRun: boolean;
      receiptId: string | null;
      docNumber: string;
      purchasedAt: string;
      stationName: string;
      matchedPurchaseId: string | null;
      totalAfterDiscount: string;
      discountAmount: string;
    }
  | { ok: false; filename: string; error: string; code: string };

/**
 * Fuel imports mirror the web: every upload is a dry run first (preview),
 * then the same file is sent again with `dryRun: false` to commit.
 */
export function useImportFuelReceipt() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ files, dryRun }: { files: PickedFile[]; dryRun: boolean }) => {
      const form = new FormData();
      for (const file of files) form.append('file', toRnFile(file));
      form.append('dryRun', String(dryRun));
      const body = (await multipartPost('/import/fuel-receipt', form)) as { results: FuelReceiptUploadResult[] };
      return body.results;
    },
    onSuccess: (_results, variables) => {
      if (!variables.dryRun) invalidateAfterImport(queryClient);
    },
  });
}

export function useRematchFuelReceipts() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () =>
      apiClient.import['fuel-receipt'].rematch
        .$post()
        .then((response) => unwrap<{ matched: number; stillUnmatched: number }>(response, 'Spárování se nezdařilo')),
    onSuccess: () => invalidateAfterImport(queryClient),
  });
}

export function useImportFuelTopups() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ file, dryRun }: { file: PickedFile; dryRun: boolean }) => {
      const form = new FormData();
      form.append('file', toRnFile(file));
      form.append('dryRun', String(dryRun));
      return multipartPost('/import/fuel-topups', form) as Promise<FuelTopUpImportSummary>;
    },
    onSuccess: (_result, variables) => {
      if (!variables.dryRun) invalidateAfterImport(queryClient);
    },
  });
}

export function useImportFuelSales() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ file, dryRun }: { file: PickedFile; dryRun: boolean }) => {
      const form = new FormData();
      form.append('file', toRnFile(file));
      form.append('dryRun', String(dryRun));
      return multipartPost('/import/fuel', form) as Promise<FuelImportSummary>;
    },
    onSuccess: (_result, variables) => {
      if (!variables.dryRun) invalidateAfterImport(queryClient);
    },
  });
}
