import { Prisma } from '@orbit-api/lib/generated/prisma/client';

/**
 * "Where did the money go this month": income split by kind, spending by
 * category, money moved into investments, and what was left.
 *
 * Only cash accounts count. A dividend or a broker deposit lives on an
 * investment account; it is a change of form, not income or spending.
 * Transfers and settlements never count as income or spending; a transfer
 * whose other leg sits on an investment account counts as invested instead.
 */

export type IncomeKind = 'regular' | 'oneTime' | 'interest' | 'other';

export interface SummaryTransaction {
  date: Date;
  kind: string;
  amountCzk: Prisma.Decimal;
  accountIsInvestment: boolean;
  categoryKey: string | null;
  categoryName: string | null;
  /** Account types of the other legs of a matched transfer. */
  partnerIsInvestment: boolean | null;
}

export interface CategorySpend {
  key: string | null;
  name: string;
  amount: Prisma.Decimal;
  /** Average monthly spend over the comparison months; null without history. */
  average: Prisma.Decimal | null;
}

export interface MonthSummary {
  income: Record<IncomeKind, Prisma.Decimal> & { total: Prisma.Decimal };
  expenses: { total: Prisma.Decimal; byCategory: CategorySpend[] };
  invested: Prisma.Decimal;
  /** income − expenses. Investing is saving, so it is not subtracted. */
  net: Prisma.Decimal;
  /** net / income × 100, or null without income. */
  savingsRate: Prisma.Decimal | null;
  /** The same rate without one-off income: what the month looks like on its own. */
  recurringSavingsRate: Prisma.Decimal | null;
}

const INCOME_BY_CATEGORY: Readonly<Record<string, IncomeKind>> = {
  income: 'regular',
  one_time_income: 'oneTime',
  interest: 'interest',
  rewards: 'interest',
};

const UNCATEGORIZED = 'Bez kategorie';

function sumBy<T>(rows: readonly T[], pick: (row: T) => Prisma.Decimal): Prisma.Decimal {
  return rows.reduce((sum, row) => sum.plus(pick(row)), new Prisma.Decimal(0));
}

function rate(net: Prisma.Decimal, income: Prisma.Decimal): Prisma.Decimal | null {
  return income.greaterThan(0) ? net.dividedBy(income).times(100) : null;
}

function isCashFlow(row: SummaryTransaction): boolean {
  return row.kind === 'NORMAL' && !row.accountIsInvestment;
}

/**
 * Money moved from cash into investments in the month, net of withdrawals.
 * A broker deposit awaiting its bank leg (PENDING_TRANSFER) counts too: from
 * the cash side it already left.
 */
function investedOf(rows: readonly SummaryTransaction[]): Prisma.Decimal {
  return rows
    .filter((row) => !row.accountIsInvestment)
    .filter((row) => (row.kind === 'INTERNAL_TRANSFER' && row.partnerIsInvestment === true) || (row.kind === 'PENDING_TRANSFER' && row.amountCzk.isNegative()))
    .reduce((sum, row) => sum.minus(row.amountCzk), new Prisma.Decimal(0));
}

/**
 * @param month rows of the selected month
 * @param history rows of the comparison months before it, for category averages
 * @param historyMonths how many months `history` covers (months with no data still count)
 */
export function summarizeMonth(month: readonly SummaryTransaction[], history: readonly SummaryTransaction[], historyMonths: number): MonthSummary {
  const cash = month.filter(isCashFlow);
  const incomeRows = cash.filter((row) => row.amountCzk.greaterThan(0));
  const expenseRows = cash.filter((row) => row.amountCzk.isNegative());

  const income = { regular: new Prisma.Decimal(0), oneTime: new Prisma.Decimal(0), interest: new Prisma.Decimal(0), other: new Prisma.Decimal(0) };
  for (const row of incomeRows) {
    const kind = INCOME_BY_CATEGORY[row.categoryKey ?? ''] ?? 'other';
    income[kind] = income[kind].plus(row.amountCzk);
  }
  const incomeTotal = income.regular.plus(income.oneTime).plus(income.interest).plus(income.other);

  // A refund lands in the category it refunds (an Alza return is positive
  // "Nákupy"); netting it there keeps a returned purchase from looking like
  // both spending and income. Positive rows in a spending category therefore
  // reduce that category, and are taken out of "other" income again.
  const spendingKeys = new Set(expenseRows.map((row) => row.categoryKey ?? ''));
  const refunds = incomeRows.filter((row) => !(row.categoryKey && row.categoryKey in INCOME_BY_CATEGORY) && row.categoryKey !== null && spendingKeys.has(row.categoryKey));
  const refundTotal = sumBy(refunds, (row) => row.amountCzk);
  income.other = income.other.minus(refundTotal);
  const netIncomeTotal = incomeTotal.minus(refundTotal);

  const spendByKey = new Map<string, { key: string | null; name: string; amount: Prisma.Decimal }>();
  for (const row of [...expenseRows, ...refunds]) {
    const id = row.categoryKey ?? '';
    const entry = spendByKey.get(id) ?? { key: row.categoryKey, name: row.categoryName ?? UNCATEGORIZED, amount: new Prisma.Decimal(0) };
    entry.amount = entry.amount.minus(row.amountCzk);
    spendByKey.set(id, entry);
  }

  const historyCash = history.filter(isCashFlow).filter((row) => row.amountCzk.isNegative() || (row.categoryKey !== null && spendByKey.has(row.categoryKey)));
  const averageOf = (key: string | null): Prisma.Decimal | null => {
    if (historyMonths <= 0) return null;
    const rows = historyCash.filter((row) => (row.categoryKey ?? null) === key && !(row.amountCzk.isPositive() && row.categoryKey && row.categoryKey in INCOME_BY_CATEGORY));
    return sumBy(rows, (row) => row.amountCzk).negated().dividedBy(historyMonths);
  };

  const byCategory = [...spendByKey.values()]
    .filter((entry) => entry.amount.isPositive())
    .map((entry) => ({ ...entry, average: averageOf(entry.key) }))
    .sort((a, b) => b.amount.comparedTo(a.amount));
  const expenseTotal = sumBy(byCategory, (entry) => entry.amount);

  const net = netIncomeTotal.minus(expenseTotal);

  return {
    income: { ...income, total: netIncomeTotal },
    expenses: { total: expenseTotal, byCategory },
    invested: investedOf(month),
    net,
    savingsRate: rate(net, netIncomeTotal),
    recurringSavingsRate: rate(net.minus(income.oneTime), netIncomeTotal.minus(income.oneTime)),
  };
}
