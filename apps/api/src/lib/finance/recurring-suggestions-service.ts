import { prisma } from '@orbit-api/lib/db/prisma';
import { learningKey } from '@orbit-api/lib/finance/auto-categorize';
import { detectBrand, fallbackIcon, type CalendarIcon } from '@orbit-api/lib/finance/calendar';
import { normalizeMerchant } from '@orbit-api/lib/finance/idempotency';
import { detectRecurringSeries, type DetectedSeries, type DetectionRow, type RecurringKind } from '@orbit-api/lib/finance/recurring-detection';
import { Prisma } from '@orbit-api/lib/generated/prisma/client';
import { counterAccountFromRaw } from '@orbit-api/lib/import/internal-transfers';
import { learnRecurringExpenseAliases } from '@orbit-api/lib/import/recurring-alias-worker';

/** How far back a series is looked for. */
const LOOKBACK_MONTHS = 6;
/** Positive rows in these categories are interest, cash or bank rewards — not a payer. */
const NON_PAYER_INCOME_KEYS = new Set(['interest', 'rewards', 'dividends', 'cash', 'one_time_income', 'transfer']);
/**
 * Expenses in these categories are never a fixed bill: money moved, interest
 * tax withheld by the bank, or everyday shopping that only looks regular.
 */
const NON_BILL_EXPENSE_KEYS = new Set(['cash', 'transfer', 'interest', 'groceries', 'restaurants', 'fuel']);

/**
 * Turns a recurring income's matching rows into income. Shared by the planning
 * route (a rule typed in by hand) and an accepted suggestion.
 */
export async function applyIncomeRuleToExisting(rule: { merchantKey: string; accountId: string | null }): Promise<void> {
  const incomeCategory = await prisma.category.findUnique({ where: { key: 'income' }, select: { id: true } });
  if (!incomeCategory) return;
  const rows = await prisma.transaction.findMany({
    where: { ...(rule.accountId ? { accountId: rule.accountId } : {}), kind: 'NORMAL', amount: { gt: 0 }, settlementId: null },
    select: { id: true, merchant: true },
  });
  const ids = rows.filter((row) => normalizeMerchant(row.merchant) === rule.merchantKey).map((row) => row.id);
  if (ids.length > 0) {
    await prisma.transaction.updateMany({ where: { id: { in: ids }, categoryId: null, settlementId: null }, data: { categoryId: incomeCategory.id } });
  }
}

/** "VANDLÍČKOVÁ JANA" reads better as "Vandlíčková Jana"; mixed case is kept as the payee wrote it. */
function readableLabel(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (collapsed !== collapsed.toUpperCase()) return collapsed;
  return collapsed.toLowerCase().replace(/(^|[\s\-–(])(\p{L})/gu, (_match, lead: string, letter: string) => lead + letter.toUpperCase());
}

async function loadDetectionRows(from: Date): Promise<DetectionRow[]> {
  const [categories, normalRows, transferRows, taggedRows, aliases, incomeRules, plans, accounts] = await Promise.all([
    prisma.category.findMany({ select: { id: true, key: true } }),
    prisma.transaction.findMany({
      where: { kind: 'NORMAL', date: { gte: from }, settlementId: null, account: { type: { not: 'INVESTMENT' } } },
      select: { id: true, accountId: true, date: true, amountCzk: true, merchant: true, rawData: true, categoryId: true, recurringExpenseId: true },
    }),
    prisma.transaction.findMany({
      where: { kind: 'INTERNAL_TRANSFER', date: { gte: from }, amountCzk: { lt: 0 }, account: { type: { in: ['CHECKING', 'SAVINGS'] } } },
      select: { id: true, accountId: true, date: true, amountCzk: true, transfer: { select: { counterpartAccountId: true, legs: { select: { accountId: true } } } } },
    }),
    prisma.transaction.findMany({ where: { recurringExpenseId: { not: null } }, select: { accountId: true, merchant: true, rawData: true } }),
    prisma.recurringExpenseAlias.findMany({ select: { accountId: true, merchantKey: true } }),
    prisma.incomeSourceRule.findMany({ where: { isActive: true }, select: { merchantKey: true, accountId: true } }),
    prisma.recurringInvestmentPlan.findMany({ where: { isActive: true }, select: { sourceAccountId: true, brokerAccountId: true } }),
    prisma.account.findMany({ select: { id: true, name: true, type: true } }),
  ]);

  const categoryKey = new Map(categories.map((category) => [category.id, category.key]));
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const trackedExpenses = new Set([
    ...taggedRows.map((row) => `${row.accountId}|${learningKey(row.merchant, counterAccountFromRaw(row.rawData))}`),
    ...aliases.map((alias) => `${alias.accountId}|${alias.merchantKey}`),
  ]);
  const trackedIncome = (accountId: string, key: string): boolean =>
    incomeRules.some((rule) => rule.merchantKey === key && (rule.accountId === null || rule.accountId === accountId));

  const rows: DetectionRow[] = [];

  for (const row of normalRows) {
    const amount = row.amountCzk?.toNumber() ?? 0;
    if (amount === 0 || row.recurringExpenseId) continue;
    const counterAccount = counterAccountFromRaw(row.rawData);
    const key = learningKey(row.merchant, counterAccount);
    if (!key) continue;
    const category = row.categoryId ? categoryKey.get(row.categoryId) : undefined;
    const label = key.startsWith('UCET ') ? `Účet ${counterAccount ?? ''}` : readableLabel(row.merchant ?? key);

    if (amount < 0) {
      if (category && NON_BILL_EXPENSE_KEYS.has(category)) continue;
      if (trackedExpenses.has(`${row.accountId}|${key}`)) continue;
      rows.push({ id: row.id, kind: 'EXPENSE', accountId: row.accountId, targetAccountId: null, groupKey: key, label, date: row.date, amount: -amount, categoryId: row.categoryId });
    } else {
      // An income rule matches on the payer's name, so a payer known only by account number can't become one.
      if (key.startsWith('UCET ')) continue;
      if (category && (NON_PAYER_INCOME_KEYS.has(category) || category !== 'income')) continue;
      if (trackedIncome(row.accountId, key)) continue;
      rows.push({ id: row.id, kind: 'INCOME', accountId: row.accountId, targetAccountId: null, groupKey: key, label, date: row.date, amount, categoryId: row.categoryId });
    }
  }

  for (const row of transferRows) {
    const targetId = row.transfer?.counterpartAccountId ?? row.transfer?.legs.find((leg) => leg.accountId !== row.accountId)?.accountId ?? null;
    const target = targetId ? accountById.get(targetId) : undefined;
    if (!target || target.id === row.accountId || (target.type !== 'INVESTMENT' && target.type !== 'SAVINGS')) continue;
    if (plans.some((plan) => plan.brokerAccountId === target.id && (plan.sourceAccountId === null || plan.sourceAccountId === row.accountId))) continue;
    rows.push({
      id: row.id,
      kind: 'SAVINGS',
      accountId: row.accountId,
      targetAccountId: target.id,
      groupKey: `TARGET ${target.id}`,
      label: target.name,
      date: row.date,
      amount: Math.abs(row.amountCzk?.toNumber() ?? 0),
      categoryId: null,
    });
  }

  return rows;
}

export interface ScanResult {
  created: { id: string; kind: RecurringKind; label: string; amount: number; dueDay: number }[];
  updated: number;
  removed: number;
}

/**
 * Looks for new series and keeps the open suggestions current. A dismissed or
 * accepted series is never offered again; an open one that stopped matching
 * (it was tracked by hand meanwhile) disappears.
 */
/** Every running series nobody tracks yet. Read-only. */
export async function findRecurringSeries(now: Date): Promise<DetectedSeries[]> {
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - LOOKBACK_MONTHS, 1));
  return detectRecurringSeries(await loadDetectionRows(from), now);
}

export async function scanRecurringSuggestions(now: Date): Promise<ScanResult> {
  const series = await findRecurringSeries(now);
  const existing = await prisma.recurringSuggestion.findMany({ select: { id: true, fingerprint: true, status: true } });
  const byFingerprint = new Map(existing.map((row) => [row.fingerprint, row]));
  const result: ScanResult = { created: [], updated: 0, removed: 0 };

  const data = (found: DetectedSeries) => ({
    amount: new Prisma.Decimal(found.amount.toFixed(2)),
    dueDay: found.dueDay,
    categoryId: found.categoryId,
    label: found.label,
    occurrences: found.occurrences.map((row) => ({ id: row.id, date: row.date.toISOString().slice(0, 10), amount: row.amount.toFixed(2) })),
  });

  for (const found of series) {
    const current = byFingerprint.get(found.fingerprint);
    if (current && current.status !== 'PENDING') continue;
    if (current) {
      await prisma.recurringSuggestion.update({ where: { id: current.id }, data: data(found) });
      result.updated += 1;
      continue;
    }
    const created = await prisma.recurringSuggestion.create({
      data: { fingerprint: found.fingerprint, kind: found.kind, accountId: found.accountId, targetAccountId: found.targetAccountId, merchantKey: found.groupKey, ...data(found) },
    });
    result.created.push({ id: created.id, kind: found.kind, label: found.label, amount: found.amount, dueDay: found.dueDay });
  }

  const live = new Set(series.map((found) => found.fingerprint));
  const stale = existing.filter((row) => row.status === 'PENDING' && !live.has(row.fingerprint)).map((row) => row.id);
  if (stale.length > 0) result.removed = (await prisma.recurringSuggestion.deleteMany({ where: { id: { in: stale } } })).count;

  return result;
}

export interface SuggestionView {
  id: string;
  kind: RecurringKind;
  label: string;
  accountName: string;
  targetAccountName: string | null;
  amount: string;
  dueDay: number;
  categoryId: string | null;
  brand: string | null;
  icon: CalendarIcon;
  occurrences: { id: string; date: string; amount: string }[];
}

interface StoredOccurrence {
  id: string;
  date: string;
  amount: string;
}

function readOccurrences(value: Prisma.JsonValue): StoredOccurrence[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return [];
    const { id, date, amount } = item;
    return typeof id === 'string' && typeof date === 'string' && typeof amount === 'string' ? [{ id, date, amount }] : [];
  });
}

export async function listPendingSuggestions(): Promise<SuggestionView[]> {
  const rows = await prisma.recurringSuggestion.findMany({
    where: { status: 'PENDING' },
    orderBy: [{ createdAt: 'asc' }],
    include: { account: { select: { name: true } }, targetAccount: { select: { name: true, provider: true } } },
  });
  return rows.map((row) => {
    const texts = [row.label, row.merchantKey, row.targetAccount?.name, row.targetAccount?.provider];
    const calendarKind = row.kind === 'SAVINGS' ? 'INVESTMENT' : row.kind;
    return {
      id: row.id,
      kind: row.kind,
      label: row.label,
      accountName: row.account.name,
      targetAccountName: row.targetAccount?.name ?? null,
      amount: row.amount.toFixed(2),
      dueDay: row.dueDay,
      categoryId: row.categoryId,
      brand: detectBrand(texts),
      icon: fallbackIcon(calendarKind, texts),
      occurrences: readOccurrences(row.occurrences),
    };
  });
}

export interface AcceptInput {
  name: string;
  amount: string;
  dueDay: number;
  categoryId: string | null;
}

export type DecisionResult = { ok: true } | { ok: false; status: 404 | 409 | 422; error: string };

/** Starts tracking the series as a fixed expense, an income source or a savings plan. */
export async function acceptSuggestion(id: string, input: AcceptInput): Promise<DecisionResult> {
  const suggestion = await prisma.recurringSuggestion.findUnique({ where: { id } });
  if (!suggestion) return { ok: false, status: 404, error: 'Návrh neexistuje' };
  if (suggestion.status !== 'PENDING') return { ok: false, status: 409, error: 'O návrhu už je rozhodnuto' };
  if (input.categoryId && !(await prisma.category.findUnique({ where: { id: input.categoryId }, select: { id: true } }))) {
    return { ok: false, status: 422, error: 'Neznámá kategorie' };
  }

  const amount = new Prisma.Decimal(input.amount);
  const occurrenceIds = readOccurrences(suggestion.occurrences).map((row) => row.id);
  let createdEntityId: string;

  if (suggestion.kind === 'EXPENSE') {
    const expense = await prisma.recurringExpense.create({
      data: { name: input.name, expectedAmount: amount, dueDay: input.dueDay, categoryId: input.categoryId ?? suggestion.categoryId, paymentAccountId: suggestion.accountId },
    });
    await prisma.transaction.updateMany({ where: { id: { in: occurrenceIds }, recurringExpenseId: null }, data: { recurringExpenseId: expense.id } });
    await learnRecurringExpenseAliases();
    createdEntityId = expense.id;
  } else if (suggestion.kind === 'INCOME') {
    const rule = await prisma.incomeSourceRule.upsert({
      where: { merchantKey_accountId: { merchantKey: suggestion.merchantKey, accountId: suggestion.accountId } },
      create: { name: input.name, merchantKey: suggestion.merchantKey, accountId: suggestion.accountId },
      update: { name: input.name, isActive: true },
    });
    await applyIncomeRuleToExisting({ merchantKey: suggestion.merchantKey, accountId: suggestion.accountId });
    createdEntityId = rule.id;
  } else {
    if (!suggestion.targetAccountId) return { ok: false, status: 422, error: 'Návrh nemá cílový účet' };
    const plan = await prisma.recurringInvestmentPlan.create({
      data: { name: input.name, sourceAccountId: suggestion.accountId, brokerAccountId: suggestion.targetAccountId, expectedAmount: amount, dueDay: input.dueDay },
    });
    createdEntityId = plan.id;
  }

  await prisma.recurringSuggestion.update({ where: { id }, data: { status: 'ACCEPTED', decidedAt: new Date(), createdEntityId } });
  return { ok: true };
}

export async function dismissSuggestion(id: string): Promise<DecisionResult> {
  const { count } = await prisma.recurringSuggestion.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'DISMISSED', decidedAt: new Date() } });
  return count === 1 ? { ok: true } : { ok: false, status: 404, error: 'Návrh neexistuje nebo už je vyřízený' };
}
