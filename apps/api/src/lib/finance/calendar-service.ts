/**
 * Builds one month of the money calendar: every recurring income, expense,
 * investment and insurance instalment, with whether it already happened.
 */
import { prisma } from '@orbit-api/lib/db/prisma';
import {
  dateInMonth,
  detectBrand,
  fallbackIcon,
  inferDay,
  insuranceDayInMonth,
  monthKey,
  parseMonth,
  statusFor,
  typicalAmount,
  type CalendarIcon,
  type CalendarKind,
  type CalendarStatus,
} from '@orbit-api/lib/finance/calendar';
import { normalizeMerchant } from '@orbit-api/lib/finance/idempotency';
import { isAccruing, perPeriodAmount } from '@orbit-api/lib/finance/insurance';

export interface CalendarEvent {
  id: string;
  kind: CalendarKind;
  title: string;
  subtitle: string | null;
  brand: string | null;
  icon: CalendarIcon;
  /** Day it happened once it did, otherwise the day it is due. YYYY-MM-DD. */
  date: string;
  expectedAmount: string;
  actualAmount: string | null;
  actualDate: string | null;
  status: CalendarStatus;
  cadence: 'MONTHLY' | 'SEMI_ANNUAL' | 'ANNUAL';
}

export interface KindTotal {
  expected: string;
  done: string;
  count: number;
  doneCount: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const INCOME_GRACE_DAYS = 3;
const INSURANCE_MATCH_DAYS = 10;
const HISTORY_MONTHS = 7;

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function startOfTodayUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function money(value: number): string {
  return value.toFixed(2);
}

export interface CalendarMonth {
  month: string;
  today: string;
  events: CalendarEvent[];
  totals: Record<CalendarKind, KindTotal>;
}

/** Null when `month` is not YYYY-MM. */
export async function loadCalendarMonth(month: string | undefined, now: Date = new Date()): Promise<CalendarMonth | null> {
  const today = startOfTodayUtc(now);
  const bounds = parseMonth(month ?? monthKey(today));
  if (!bounds) return null;

  // Enough history before the earlier of the shown month and today to learn each payment's usual day and amount.
  const windowFrom = new Date(Math.min(bounds.from.getTime(), Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)));
  windowFrom.setUTCMonth(windowFrom.getUTCMonth() - HISTORY_MONTHS);
  const windowTo = new Date(Math.max(bounds.to.getTime(), today.getTime() + DAY_MS));

  const [expenses, incomeRules, plans, policies, incoming, deposits] = await Promise.all([
    prisma.recurringExpense.findMany({
      where: { isActive: true },
      select: {
        id: true, name: true, expectedAmount: true, dueDay: true, graceDays: true, startsOn: true, endsOn: true, createdAt: true,
        category: { select: { key: true } },
        paymentAccount: { select: { name: true } },
        transactions: { where: { amountCzk: { lt: 0 }, kind: 'NORMAL' }, select: { date: true, amountCzk: true, merchant: true, account: { select: { name: true } } }, orderBy: { date: 'desc' } },
      },
    }),
    prisma.incomeSourceRule.findMany({ where: { isActive: true }, select: { id: true, name: true, merchantKey: true, accountId: true, createdAt: true, account: { select: { name: true } } } }),
    prisma.recurringInvestmentPlan.findMany({
      where: { isActive: true },
      select: { id: true, name: true, brokerAccountId: true, expectedAmount: true, dueDay: true, graceDays: true, startsOn: true, endsOn: true, createdAt: true, brokerAccount: { select: { name: true, provider: true } } },
    }),
    prisma.insurancePolicy.findMany({ select: { id: true, vehicleName: true, vehicleType: true, annualCost: true, paymentFrequency: true, startDate: true, status: true } }),
    prisma.transaction.findMany({
      where: { kind: 'NORMAL', amountCzk: { gt: 0 }, date: { gte: windowFrom, lt: windowTo }, account: { type: { not: 'INVESTMENT' } } },
      select: { accountId: true, date: true, amountCzk: true, merchant: true },
    }),
    prisma.transaction.findMany({
      where: { kind: 'INTERNAL_TRANSFER', date: { gte: windowFrom, lt: windowTo } },
      select: { accountId: true, date: true, amountCzk: true, transfer: { select: { counterpartAccountId: true } } },
    }),
  ]);

  const inMonth = (date: Date): boolean => date >= bounds.from && date < bounds.to;
  const monthIndex = (date: Date): number => date.getUTCFullYear() * 12 + date.getUTCMonth();
  const targetIndex = bounds.year * 12 + bounds.month - 1;
  const events: CalendarEvent[] = [];

  for (const expense of expenses) {
    if (expense.startsOn && monthIndex(expense.startsOn) > targetIndex) continue;
    if (expense.endsOn && monthIndex(expense.endsOn) < targetIndex) continue;
    const firstPaid = expense.transactions.at(-1)?.date ?? expense.createdAt;
    if (monthIndex(firstPaid) > targetIndex) continue;
    const day = expense.dueDay ?? inferDay(expense.transactions.map((row) => row.date));
    if (day === null) continue;
    const due = dateInMonth(bounds, day);
    const paid = expense.transactions.filter((row) => inMonth(row.date));
    const actual = paid.reduce((sum, row) => sum + Math.abs(row.amountCzk?.toNumber() ?? 0), 0);
    const texts = [expense.name, ...expense.transactions.slice(0, 5).map((row) => row.merchant)];
    events.push({
      id: `expense:${expense.id}`,
      kind: 'EXPENSE',
      title: expense.name,
      subtitle: expense.paymentAccount?.name ?? expense.transactions[0]?.account.name ?? null,
      brand: detectBrand(texts),
      icon: fallbackIcon('EXPENSE', texts),
      date: isoDay(paid[0]?.date ?? due),
      expectedAmount: money(expense.expectedAmount.toNumber()),
      actualAmount: paid.length ? money(actual) : null,
      actualDate: paid[0] ? isoDay(paid[0].date) : null,
      status: statusFor({ done: paid.length > 0, due, graceDays: expense.graceDays, today, checkable: true }),
      cadence: 'MONTHLY',
    });
  }

  for (const rule of incomeRules) {
    const byMerchant = incoming.filter((row) => (!rule.accountId || row.accountId === rule.accountId) && normalizeMerchant(row.merchant) === rule.merchantKey);
    const usual = typicalAmount(byMerchant.map((row) => ({ date: row.date, amount: row.amountCzk?.toNumber() ?? 0 })));
    // A payer's own note sometimes replaces their name on one payment; on a
    // rule tied to one account, the usual amount still identifies it.
    const matches = rule.accountId && usual !== null
      ? incoming.filter((row) => row.accountId === rule.accountId && (normalizeMerchant(row.merchant) === rule.merchantKey || row.amountCzk?.toNumber() === usual))
      : byMerchant;
    if (matches.length === 0 || usual === null) continue;
    const first = matches.reduce((min, row) => (row.date < min ? row.date : min), matches[0]!.date);
    if (monthIndex(first) > targetIndex) continue;
    const day = inferDay(matches.map((row) => row.date)) ?? 1;
    const due = dateInMonth(bounds, day);
    const received = matches.filter((row) => inMonth(row.date)).sort((a, b) => a.date.getTime() - b.date.getTime());
    const actual = received.reduce((sum, row) => sum + (row.amountCzk?.toNumber() ?? 0), 0);
    const texts = [rule.name, rule.merchantKey];
    events.push({
      id: `income:${rule.id}`,
      kind: 'INCOME',
      title: rule.name,
      subtitle: rule.account?.name ?? null,
      brand: detectBrand(texts),
      icon: fallbackIcon('INCOME', texts),
      date: isoDay(received[0]?.date ?? due),
      expectedAmount: money(usual),
      actualAmount: received.length ? money(actual) : null,
      actualDate: received[0] ? isoDay(received[0].date) : null,
      status: statusFor({ done: received.length > 0, due, graceDays: INCOME_GRACE_DAYS, today, checkable: true }),
      cadence: 'MONTHLY',
    });
  }

  for (const plan of plans) {
    if (plan.startsOn && monthIndex(plan.startsOn) > targetIndex) continue;
    if (plan.endsOn && monthIndex(plan.endsOn) < targetIndex) continue;
    const expected = plan.expectedAmount.toNumber();
    // The broker's own leg, or the paying leg of a one-sided transfer into it.
    const legs = deposits
      .filter((row) => (row.accountId === plan.brokerAccountId && (row.amountCzk?.toNumber() ?? 0) > 0) || (row.transfer?.counterpartAccountId === plan.brokerAccountId && (row.amountCzk?.toNumber() ?? 0) < 0))
      .map((row) => ({ date: row.date, amount: Math.abs(row.amountCzk?.toNumber() ?? 0) }));
    const firstExact = legs.filter((leg) => leg.amount === expected).reduce<Date | null>((min, leg) => (!min || leg.date < min ? leg.date : min), null);
    if (monthIndex(firstExact ?? plan.createdAt) > targetIndex) continue;
    const due = dateInMonth(bounds, plan.dueDay);
    const sent = legs.filter((leg) => inMonth(leg.date)).sort((a, b) => Math.abs(a.amount - expected) - Math.abs(b.amount - expected));
    const texts = [plan.name, plan.brokerAccount.name, plan.brokerAccount.provider];
    events.push({
      id: `investment:${plan.id}`,
      kind: 'INVESTMENT',
      title: plan.name,
      subtitle: plan.brokerAccount.name,
      brand: detectBrand(texts),
      icon: fallbackIcon('INVESTMENT', texts),
      date: isoDay(sent[0]?.date ?? due),
      expectedAmount: money(expected),
      actualAmount: sent[0] ? money(sent[0].amount) : null,
      actualDate: sent[0] ? isoDay(sent[0].date) : null,
      status: statusFor({ done: sent.length > 0, due, graceDays: plan.graceDays, today, checkable: true }),
      cadence: 'MONTHLY',
    });
  }

  const insuranceRows = policies.some((policy) => isAccruing(policy))
    ? await prisma.transaction.findMany({
        where: { kind: 'NORMAL', amountCzk: { lt: 0 }, date: { gte: new Date(bounds.from.getTime() - INSURANCE_MATCH_DAYS * DAY_MS), lt: new Date(bounds.to.getTime() + INSURANCE_MATCH_DAYS * DAY_MS) } },
        select: { date: true, amountCzk: true },
      })
    : [];
  for (const policy of policies) {
    if (!isAccruing(policy)) continue;
    const day = insuranceDayInMonth(policy.startDate, policy.paymentFrequency, bounds);
    if (day === null) continue;
    const due = dateInMonth(bounds, day);
    const amount = perPeriodAmount(policy.annualCost, policy.paymentFrequency).toNumber();
    const paid = insuranceRows.find((row) => Math.abs(Math.abs(row.amountCzk?.toNumber() ?? 0) - amount) < 0.5 && Math.abs(row.date.getTime() - due.getTime()) <= INSURANCE_MATCH_DAYS * DAY_MS);
    events.push({
      id: `insurance:${policy.id}`,
      kind: 'INSURANCE',
      title: policy.vehicleName,
      subtitle: policy.paymentFrequency === 'ANNUAL' ? 'Roční pojistné' : policy.paymentFrequency === 'SEMI_ANNUAL' ? 'Pololetní pojistné' : 'Měsíční pojistné',
      brand: 'generali',
      icon: policy.vehicleType === 'MOTORCYCLE' || policy.vehicleType === 'MOPED' ? 'motorcycle' : 'car',
      date: isoDay(paid && inMonth(paid.date) ? paid.date : due),
      expectedAmount: money(amount),
      actualAmount: paid ? money(Math.abs(paid.amountCzk?.toNumber() ?? 0)) : null,
      actualDate: paid ? isoDay(paid.date) : null,
      status: statusFor({ done: Boolean(paid), due, graceDays: INSURANCE_MATCH_DAYS, today, checkable: false }),
      cadence: policy.paymentFrequency,
    });
  }

  const order: Record<CalendarKind, number> = { INCOME: 0, EXPENSE: 1, INSURANCE: 2, INVESTMENT: 3 };
  events.sort((a, b) => a.date.localeCompare(b.date) || order[a.kind] - order[b.kind] || Number(b.expectedAmount) - Number(a.expectedAmount));

  const totals = Object.fromEntries(
    (['INCOME', 'EXPENSE', 'INSURANCE', 'INVESTMENT'] as const).map((kind) => {
      const rows = events.filter((event) => event.kind === kind);
      const total: KindTotal = {
        expected: money(rows.reduce((sum, row) => sum + Number(row.expectedAmount), 0)),
        done: money(rows.reduce((sum, row) => sum + Number(row.actualAmount ?? 0), 0)),
        count: rows.length,
        doneCount: rows.filter((row) => row.status === 'DONE').length,
      };
      return [kind, total];
    }),
  ) as Record<CalendarKind, KindTotal>;

  return { month: `${bounds.year}-${String(bounds.month).padStart(2, '0')}`, today: isoDay(today), events, totals };
}
