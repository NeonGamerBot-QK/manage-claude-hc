import type {
  BillingState,
  Identity,
  MonthSummary,
  Overview,
  OverviewStats,
  PaymentRow,
  PersonView,
  UserRow,
} from "../types";

/** "September 2026" -> timestamp, so month labels sort chronologically (Payments has no real date field). */
export function monthSortKey(month: string): number {
  const [monthName, year] = month.split(" ");
  return new Date(`${monthName} 1, ${year}`).getTime() || 0;
}

/** The label billing uses for the current month, e.g. "November 2026". */
export function currentMonthLabel(now = new Date()): string {
  return now.toLocaleString("en-US", { month: "long", year: "numeric" });
}

/** Maps one payment record to how far billing has escalated for that person. */
export function deriveBillingState(
  payment: PaymentRow | undefined,
  deactivated: boolean,
): BillingState {
  if (deactivated) return "deactivated";
  if (payment?.paid) return "paid";
  if (payment?.demoted) return "deactivated";
  if (!payment) return "noRecord";
  if (payment.lateTwo) return "lateTwo";
  if (payment.lateOne) return "lateOne";
  return "unpaid";
}

const ESCALATION_ORDER: BillingState[] = [
  "lateTwo",
  "lateOne",
  "unpaid",
  "noRecord",
];

/**
 * Builds the overview page's numbers from plain rows, so the demo and Airtable stores share
 * one definition of "paid", "expected" and "needs attention".
 */
export function buildOverview(
  users: UserRow[],
  payments: PaymentRow[],
  pendingInvites: number,
  hcb: { balanceUsd?: number; anthropicChargedUsd?: number },
  month = currentMonthLabel(),
): Overview {
  const active = users.filter((user) => !user.deactivated);

  const stats: OverviewStats = {
    month,
    seatsTotal: active.length,
    seatsPaid: active.filter((user) => user.billingState === "paid").length,
    premiumSeats: active.filter((user) => user.premium).length,
    standardSeats: active.filter((user) => !user.premium).length,
    expectedUsd: active.reduce((sum, user) => sum + user.monthlyUsd, 0),
    collectedUsd: active
      .filter((user) => user.billingState === "paid")
      .reduce((sum, user) => sum + user.monthlyUsd, 0),
    unpaidNotFlagged: active.filter(
      (user) =>
        user.billingState === "unpaid" || user.billingState === "noRecord",
    ).length,
    unpaidLateOne: active.filter((user) => user.billingState === "lateOne")
      .length,
    unpaidLateTwo: active.filter((user) => user.billingState === "lateTwo")
      .length,
    deactivatedPeople: users.length - active.length,
    pendingInvites,
    hcbBalanceUsd: hcb.balanceUsd,
    anthropicChargedUsd: hcb.anthropicChargedUsd,
    generatedAt: new Date().toISOString(),
  };

  const needsAttention = active
    .filter((user) => user.billingState !== "paid")
    .sort(
      (a, b) =>
        ESCALATION_ORDER.indexOf(a.billingState) -
        ESCALATION_ORDER.indexOf(b.billingState),
    );

  return { stats, history: buildHistory(payments), needsAttention };
}

/** Collected vs expected per month for the last six months that have any payment records. */
export function buildHistory(
  payments: PaymentRow[],
  monthsShown = 6,
): MonthSummary[] {
  const byMonth = new Map<string, MonthSummary>();
  for (const payment of payments) {
    const summary = byMonth.get(payment.month) ?? {
      month: payment.month,
      collectedUsd: 0,
      expectedUsd: 0,
      paidCount: 0,
      totalCount: 0,
    };
    summary.expectedUsd += payment.amountUsd;
    summary.totalCount += 1;
    if (payment.paid) {
      summary.collectedUsd += payment.amountUsd;
      summary.paidCount += 1;
    }
    byMonth.set(payment.month, summary);
  }
  return [...byMonth.values()]
    .sort((a, b) => monthSortKey(a.month) - monthSortKey(b.month))
    .slice(-monthsShown);
}

const PERSON_VIEW_MONTHS = 6;

/** Builds the self-service view from a user's row and their payment rows (any order, any months). */
export function buildPersonView(
  user: UserRow,
  payments: PaymentRow[],
): PersonView {
  const entries = payments
    .filter((payment) => payment.personId === user.id)
    .sort((a, b) => monthSortKey(b.month) - monthSortKey(a.month))
    .slice(0, PERSON_VIEW_MONTHS)
    .map(
      ({
        id,
        month,
        paid,
        paymentDate,
        txnId,
        lateOne,
        lateTwo,
        demoted,
        code,
      }) => ({
        id,
        month,
        paid,
        paymentDate,
        txnId,
        lateOne,
        lateTwo,
        demoted,
        code,
      }),
    );
  return {
    userId: user.id,
    email: user.email,
    amountDueMonthly: user.monthlyUsd,
    deactivated: user.deactivated,
    entries,
  };
}

/**
 * Finds the Claude user a signed-in identity belongs to. Slack ID wins over email, because the
 * Slack bot keys everything on it; email is the fallback for people whose Slack ID isn't filled in.
 */
export function matchIdentity(
  users: { id: string; slackId?: string; email?: string }[],
  identity: Identity,
): string | undefined {
  if (identity.slackId) {
    const bySlack = users.find((user) => user.slackId === identity.slackId);
    if (bySlack) return bySlack.id;
  }
  const email = identity.email?.trim().toLowerCase();
  return email
    ? users.find((user) => user.email?.trim().toLowerCase() === email)?.id
    : undefined;
}
