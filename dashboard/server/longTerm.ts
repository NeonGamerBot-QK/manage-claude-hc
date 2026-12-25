/** The member-facing side of long-term plans: see, start and cancel your own. */
import {
  LONG_TERM_MONTHS,
  buildConfirmationPhrase,
  isLocked,
  listCoveredMonths,
  type LongTermPlan,
  type LongTermStore,
} from "../../modules/longTerm";
import { PREMIUM_SEAT_PRICE_USD, SEAT_PRICE_USD } from "../../modules/config";
import type { LongTermStatus } from "../types";

/** What a plan needs to know about the person. */
export interface Seat {
  email: string;
  premium: boolean;
  deactivated: boolean;
}

export class LongTermService {
  constructor(
    private readonly store: LongTermStore,
    private readonly getSeat: (userId: string) => Promise<Seat>,
    private readonly getDonationLink: () => Promise<string>,
  ) {}

  private async findCurrent(userId: string): Promise<LongTermPlan | undefined> {
    const mine = (await this.store.listPlans()).filter(
      (plan) => plan.userId === userId,
    );
    return (
      mine.find((plan) => isLocked(plan)) ?? mine.find((plan) => !plan.paidDate)
    );
  }

  /** True while a paid plan is running, so the plan type must not be changed. */
  async isLocked(userId: string): Promise<boolean> {
    return (await this.store.listPlans()).some(
      (plan) => plan.userId === userId && isLocked(plan),
    );
  }

  async getStatus(userId: string): Promise<LongTermStatus> {
    const seat = await this.getSeat(userId);
    const monthlyUsd = seat.premium ? PREMIUM_SEAT_PRICE_USD : SEAT_PRICE_USD;
    const plan = await this.findCurrent(userId);
    const status: LongTermStatus = {
      available: true,
      premium: seat.premium,
      options: LONG_TERM_MONTHS.map((months) => ({
        months,
        amountUsd: months * monthlyUsd,
        phrase: buildConfirmationPhrase(months),
      })),
    };
    if (!plan) return status;
    const summary = {
      months: plan.months,
      amountUsd: plan.amountUsd,
      premium: plan.premium,
      code: plan.code,
    };
    if (plan.paidDate && plan.startMonth) {
      const covered = listCoveredMonths(plan.startMonth, plan.months);
      return {
        ...status,
        active: {
          ...summary,
          startMonth: covered[0]!,
          endMonth: covered.at(-1)!,
        },
      };
    }
    const cents = String(Math.round(plan.amountUsd * 100));
    const donation = new URL(await this.getDonationLink());
    donation.searchParams.set("amount", cents);
    donation.searchParams.set("email", seat.email);
    donation.searchParams.set("name", seat.email.split("@")[0]!);
    donation.searchParams.set(
      "message",
      `Claude ${plan.months} months for ${seat.email} ${plan.code}`,
    );
    donation.searchParams.set("goods", "true");
    const transfer = new URL("https://hcb.hackclub.com/disbursements/new");
    transfer.searchParams.set("amount", cents);
    transfer.searchParams.set("message", plan.code);
    transfer.searchParams.set("transfer_type", "payment");
    transfer.searchParams.set(
      "disbursement[payment_category_slug]",
      "software-subscriptions",
    );
    return {
      ...status,
      pending: {
        ...summary,
        donationUrl: donation.toString(),
        transferUrl: transfer.toString(),
      },
    };
  }

  /**
   * Creates a plan waiting for payment, replacing any unpaid one.
   * @throws if the months or typed phrase are wrong, a plan is running, or access is deactivated.
   */
  async start(
    userId: string,
    months: number,
    confirmation: string,
  ): Promise<LongTermStatus> {
    if (!LONG_TERM_MONTHS.some((option) => option === months))
      throw new Error("Choose 6 or 12 months.");
    if (confirmation !== buildConfirmationPhrase(months))
      throw new Error(
        `Type "${buildConfirmationPhrase(months)}" exactly to confirm.`,
      );
    const seat = await this.getSeat(userId);
    if (seat.deactivated)
      throw new Error("Your access is deactivated. Ask neon first.");
    if (await this.isLocked(userId))
      throw new Error("You already have a long-term plan running.");
    await this.cancel(userId);
    await this.store.create({
      code: `LT-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      userId,
      months,
      premium: seat.premium,
      amountUsd:
        months * (seat.premium ? PREMIUM_SEAT_PRICE_USD : SEAT_PRICE_USD),
    });
    return this.getStatus(userId);
  }

  /** Drops an unpaid plan. Paid plans can't be cancelled. */
  async cancel(userId: string): Promise<void> {
    for (const plan of await this.store.listPlans())
      if (plan.userId === userId && !plan.paidDate)
        await this.store.remove(plan.id);
  }
}
