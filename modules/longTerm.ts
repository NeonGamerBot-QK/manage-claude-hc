/**
 * Long-term plans: a member prepays 6 or 12 months. The plan starts when the payment arrives, and
 * from then until the last covered month their plan type is locked and billing counts them as paid.
 */
import { listPaymentCodes } from "./paymentText";
import { airtableTables, type AutopayTables } from "./autopayStore";

export const LONG_TERM_TABLE = "Long Term Plans";
export const LONG_TERM_MONTHS = [6, 12] as const;

export interface LongTermPlan {
  /** Airtable record ID. */
  id: string;
  /** The full "LT-…" code the payment has to carry. */
  code: string;
  userId: string;
  months: number;
  premium: boolean;
  amountUsd: number;
  /** First covered month, e.g. "December 2026". Set when paid. */
  startMonth?: string;
  paidDate?: string;
  txnId?: string;
}

/** What the member has to type before a plan is created. */
export function buildConfirmationPhrase(months: number): string {
  return `I cannot change my plan for ${months} months`;
}

/** The month labels a plan covers, starting at `startMonth`. */
export function listCoveredMonths(
  startMonth: string,
  months: number,
): string[] {
  const start = new Date(`1 ${startMonth}`);
  return Array.from({ length: months }, (_, index) =>
    new Date(start.getFullYear(), start.getMonth() + index, 1).toLocaleString(
      "en-US",
      { month: "long", year: "numeric" },
    ),
  );
}

/** True if this paid plan pays for `month`. */
export function coversMonth(plan: LongTermPlan, month: string): boolean {
  return Boolean(
    plan.paidDate &&
    plan.startMonth &&
    listCoveredMonths(plan.startMonth, plan.months).includes(month),
  );
}

/** True from payment until the last covered month ends; the plan type can't change meanwhile. */
export function isLocked(plan: LongTermPlan, now: Date = new Date()): boolean {
  if (!plan.paidDate || !plan.startMonth) return false;
  const last = listCoveredMonths(plan.startMonth, plan.months).at(-1)!;
  const end = new Date(`1 ${last}`);
  return now < new Date(end.getFullYear(), end.getMonth() + 1, 1);
}

export class LongTermStore {
  constructor(private readonly tables: AutopayTables = airtableTables) {}

  async listPlans(): Promise<LongTermPlan[]> {
    let rows;
    try {
      rows = await this.tables.list(LONG_TERM_TABLE, "TRUE()");
    } catch (error) {
      // Before the table exists there are no plans; any other failure must not look like "none".
      const { statusCode } = error as { statusCode?: number };
      if (statusCode === 403 || statusCode === 404) return [];
      throw error;
    }
    return rows.map(({ id, fields }) => ({
      id,
      code: fields["code"] as string,
      userId: fields["user_id"] as string,
      months: fields["months"] as number,
      premium: Boolean(fields["premium"]),
      amountUsd: fields["amount_usd"] as number,
      startMonth: (fields["start_month"] as string) || undefined,
      paidDate: (fields["paid_date"] as string) || undefined,
      txnId: (fields["txn"] as string) || undefined,
    }));
  }

  async create(
    plan: Pick<
      LongTermPlan,
      "code" | "userId" | "months" | "premium" | "amountUsd"
    >,
  ): Promise<void> {
    await this.tables.create(LONG_TERM_TABLE, {
      code: plan.code,
      user_id: plan.userId,
      months: plan.months,
      premium: plan.premium,
      amount_usd: plan.amountUsd,
    });
  }

  async markPaid(
    id: string,
    payment: { startMonth: string; paidDate: string; txnId: string },
  ): Promise<void> {
    await this.tables.update(LONG_TERM_TABLE, id, {
      start_month: payment.startMonth,
      paid_date: payment.paidDate,
      txn: payment.txnId,
    });
  }

  async remove(id: string): Promise<void> {
    await this.tables.remove(LONG_TERM_TABLE, id);
  }
}

/** The paid plan covering this person's `month`, if there is one. */
export async function findCoveringPlan(
  userId: string,
  month: string,
  store: LongTermStore = new LongTermStore(),
): Promise<LongTermPlan | undefined> {
  return (await store.listPlans()).find(
    (plan) => plan.userId === userId && coversMonth(plan, month),
  );
}

/**
 * The donation or HCB transfer that paid a plan: exact amount, naming only this plan's code.
 * @param usedPaymentIds - Payments already counted for something else.
 */
export function findPlanPayment(
  plan: LongTermPlan,
  payments: { id: string; date: string; amountCents: number; text: string }[],
  usedPaymentIds: ReadonlySet<string> = new Set(),
): { id: string; date: string } | undefined {
  return payments.find((payment) => {
    const codes = listPaymentCodes(payment.text);
    return (
      !usedPaymentIds.has(payment.id) &&
      payment.amountCents === Math.round(plan.amountUsd * 100) &&
      codes.length === 1 &&
      codes[0] === plan.code
    );
  });
}
