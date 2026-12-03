/**
 * A transfer between two accounts that both belong to us appears twice: once as
 * an outgoing row on one statement and once as an incoming row on the other.
 * Counting both inflates income and spending by the same amount and distorts
 * cash-flow, so they are flagged on import and skipped by every aggregate.
 */

/**
 * Reduces an account number to its comparable core.
 *
 * Statements are inconsistent: the owning account is printed as
 * "204370628/0600" while the same account as a counterparty is just
 * "204370628". Prefixed accounts ("670100-2205220540") keep only the part after
 * the dash, which is the account number proper.
 */
export function normalizeAccountNumber(value: string): string {
  const trimmed = value.trim().replace(/\s/g, '');

  if (!trimmed) {
    return '';
  }

  const withoutBankCode = trimmed.split('/')[0] ?? '';
  const withoutPrefix = withoutBankCode.includes('-')
    ? (withoutBankCode.split('-').pop() ?? '')
    : withoutBankCode;

  // Leading zeros are cosmetic: "0204370628" and "204370628" are one account.
  return withoutPrefix.replace(/^0+(?=\d)/, '');
}

export interface OwnAccountNumbers {
  externalId: string | null;
  /** A shared collection account payments to this account go to (see `Account.paymentAccount`). */
  paymentAccount?: string | null;
}

/** The account numbers a payment to this account can be sent to. */
function accountNumbersOf(account: OwnAccountNumbers): string[] {
  return [account.externalId, account.paymentAccount ?? null].flatMap((value) => {
    const normalized = value ? normalizeAccountNumber(value) : '';
    return normalized ? [normalized] : [];
  });
}

/** Builds the set of account numbers Orbit knows about. */
export function buildOwnAccountIndex(accounts: readonly OwnAccountNumbers[]): Set<string> {
  return new Set(accounts.flatMap(accountNumbersOf));
}

/** "0246065338" and "246065338" are one symbol; banks pad it either way. */
export function normalizePaymentReference(value: string): string {
  return value.replace(/\s/g, '').replace(/^0+(?=\d)/, '');
}

export interface TransferTargetAccount extends OwnAccountNumbers {
  id: string;
  paymentReferences: readonly string[];
}

export type TransferTarget =
  /** The counterparty is none of our accounts. */
  | { status: 'none' }
  /** Exactly one account fits. */
  | { status: 'resolved'; accountId: string }
  /**
   * The counterparty is ours, but the symbol does not say which account: a
   * shared collection account with an unknown or missing symbol. Left for a
   * person; only a statement leg on one of `accountIds` may still pair it.
   */
  | { status: 'unresolved'; accountIds: string[] };

/**
 * Which of our accounts a payment went to. Several products of one provider
 * (two Portu portfolios, NN's pension and DIP) share one collection account
 * and differ only in the Variabilní symbol:
 *
 * - one account behind the number and no symbols on it: that account, as before;
 * - otherwise the symbol decides, and a symbol no account claims decides nothing.
 *
 * `accounts` must exclude the account the payment was made from.
 */
export function resolveTransferTarget(
  counterAccount: string | null,
  variableSymbol: string | null,
  accounts: readonly TransferTargetAccount[],
): TransferTarget {
  const symbol = variableSymbol ? normalizePaymentReference(variableSymbol) : '';
  const claims = (account: TransferTargetAccount): boolean =>
    symbol !== '' && account.paymentReferences.some((reference) => normalizePaymentReference(reference) === symbol);
  const number = counterAccount ? normalizeAccountNumber(counterAccount) : '';

  // A row from the e-mail fallback has no counterparty account, only the
  // symbol in its text. A symbol one of our accounts claims is ours alone
  // (a portfolio or contract number), so it is enough on its own.
  if (!number) {
    const claimed = accounts.filter(claims);
    const match = claimed[0];
    return claimed.length === 1 && match ? { status: 'resolved', accountId: match.id } : { status: 'none' };
  }

  const candidates = accounts.filter((account) => accountNumbersOf(account).includes(number));
  if (candidates.length === 0) return { status: 'none' };

  const only = candidates[0];
  if (candidates.length === 1 && only && only.paymentReferences.length === 0) return { status: 'resolved', accountId: only.id };

  const bySymbol = candidates.filter(claims);
  const match = bySymbol[0];
  if (bySymbol.length === 1 && match) return { status: 'resolved', accountId: match.id };

  return { status: 'unresolved', accountIds: (bySymbol.length > 1 ? bySymbol : candidates).map((account) => account.id) };
}

/**
 * True when the counterparty is one of our own accounts.
 *
 * `ownAccounts` must exclude the account being imported: a statement never
 * lists itself as the counterparty, but a self-match would silently flag
 * genuine payments if it ever did.
 */
export function isInternalTransfer(counterAccount: string | null, ownAccounts: ReadonlySet<string>): boolean {
  if (!counterAccount) {
    return false;
  }

  const normalized = normalizeAccountNumber(counterAccount);

  return normalized.length > 0 && ownAccounts.has(normalized);
}

/**
 * Moneta card/bank transfer text used for broker funding when no counter-account
 * is exported: "Trading 212", "T212", or a Portu payee in the payee text. A live
 * sync row carries only the payee, and a person types "T212" or "Portu" as
 * readily as the full name.
 */
export function isBrokerFunding(merchant: string | null, description: string | null, amount: string): boolean {
  if (!amount.trim().startsWith('-')) return false;
  const text = `${merchant ?? ''} ${description ?? ''}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
  return /TRADING\s*212|\bT212\b|\bPORTU\b/.test(text);
}

/**
 * Raw-payload fields that name the counterparty account, one per source
 * shape: Moneta CSV, Moneta XML, the PDF statement's first line, and the live
 * sync's own field. The PDF line also holds a plain label ("PLATBA KARTOU")
 * where there is no counterparty, so only a value starting with a digit counts.
 */
const COUNTER_ACCOUNT_FIELDS = ['Číslo protiúčtu', '@other-account-number', 'counterAccount', 'middle'] as const;

/**
 * Recovers the counterparty account from a stored `rawData`. A row written
 * before the other account had its number in Orbit (or by a source that sent
 * the number in a field the importer did not read) can still be recognized as
 * a transfer later, without re-importing anything.
 */
export function counterAccountFromRaw(rawData: unknown): string | null {
  if (typeof rawData !== 'object' || rawData === null || Array.isArray(rawData)) return null;
  const raw = rawData as Record<string, unknown>;

  for (const field of COUNTER_ACCOUNT_FIELDS) {
    const value = raw[field];
    if (typeof value === 'string' && /^\s*\d/.test(value)) return value.trim();
  }

  return null;
}

/** Raw-payload fields that hold the Variabilní symbol: Moneta CSV and live sync, Moneta XML. */
const VARIABLE_SYMBOL_FIELDS = ['Variabilní Symbol', '@var-sym', 'variableSymbol'] as const;

export function variableSymbolFromRaw(rawData: unknown): string | null {
  if (typeof rawData !== 'object' || rawData === null || Array.isArray(rawData)) return null;
  const raw = rawData as Record<string, unknown>;

  for (const field of VARIABLE_SYMBOL_FIELDS) {
    const value = raw[field];
    if (typeof value === 'string' && /\d/.test(value)) return value.trim();
  }

  // The e-mail fallback keeps it only in the text: "TRVALÝ PŘÍK.K ÚHRADĚ, 26158785, VS: 21333802".
  const merchant = raw.merchant;
  const inText = typeof merchant === 'string' ? /\bVS:\s*(\d+)/.exec(merchant) : null;
  return inText?.[1] ?? null;
}
