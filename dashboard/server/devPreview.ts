/**
 * Dev-mode only: shows what auto-pay and a monthly donation would send for the signed-in person,
 * and can force one real pull from their own org. Previewing never writes anything.
 */
import { buildTransferName } from "../../modules/autopay";
import {
  isFailedTransferStatus,
  type MemberHcbClient,
} from "../../modules/autopayHcb";
import type { AutopayStore } from "../../modules/autopayStore";
import { HQ_ORG_SLUG } from "../../modules/config";
import { buildMonthlyDonationUrl } from "../../modules/monthlyDonation";
import type { AutopayStatus, DevPreview } from "../types";

/** Stands in for the code that a real pull creates along with the month's Payments record. */
const PENDING_CODE = "<created at pull time>";

/** True only when explicitly switched on, and never in a production build. */
export function isDevMode(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.DASH_DEV_MODE === "true" && env.NODE_ENV !== "production";
}

/**
 * Lays out the pull and the donation from what billing and auto-pay know.
 * @param target - This month's billing state for the person.
 * @param account - Their auto-pay settings, if auto-pay is set up.
 * @param donationLink - The HQ donation page.
 */
export function buildDevPreview(
  userId: string,
  target: {
    email: string;
    month: string;
    paid: boolean;
    deactivated: boolean;
    amountCents: number;
    paymentCode?: string;
  },
  account: Pick<AutopayStatus, "sourceOrgName" | "enabled"> | undefined,
  donationLink: string,
): DevPreview {
  const monthlyUrl = buildMonthlyDonationUrl(
    donationLink,
    userId,
    target.email,
    target.amountCents / 100,
  );
  const donation = new URL(monthlyUrl).searchParams;
  return {
    pull: {
      amountUsd: target.amountCents / 100,
      from: account?.sourceOrgName ?? "No organization chosen",
      to: HQ_ORG_SLUG,
      // HCB transfers take a single text field, which is both the name and the memo.
      nameAndMemo: buildTransferName(
        target.month,
        target.paymentCode ?? PENDING_CODE,
      ),
      skippedBecause: target.deactivated
        ? "the account is deactivated"
        : target.paid
          ? `${target.month} is already covered`
          : !account?.enabled
            ? "auto-pay is off"
            : undefined,
    },
    donation: {
      amountUsd: target.amountCents / 100,
      donorName: donation.get("name")!,
      memo: donation.get("message")!,
      url: monthlyUrl,
    },
  };
}

/**
 * Sends a real transfer now, even if the month is already paid. It ignores DRY_RUN and
 * DISABLE_BILLING, and a failure never counts towards deactivation.
 * @param target - This month's billing state; it must already have a PAY- code.
 * @returns HCB's transfer ID and status.
 * @throws if no organization is connected, there is no code, or HCB refuses the transfer.
 */
export async function forceDevPull(
  deps: {
    store: Pick<
      AutopayStore,
      "getAccount" | "recordAttempt" | "updateAttempt" | "deleteAttempt"
    >;
    hcb: Pick<MemberHcbClient, "createTransfer">;
  },
  userId: string,
  target: {
    month: string;
    paid: boolean;
    amountCents: number;
    paymentCode?: string;
  },
): Promise<{ transferId: string; status: string }> {
  const account = await deps.store.getAccount(userId);
  if (!account?.sourceOrgId)
    throw new Error("Connect HCB and choose an organization first.");
  if (!target.paymentCode)
    throw new Error(`There is no ${target.month} PAY- code yet.`);

  // In an unpaid month, log it first so the scheduled cycle can't also pull.
  const attemptId = target.paid
    ? undefined
    : await deps.store.recordAttempt({
        userId,
        month: target.month,
        outcome: "submitted",
      });
  try {
    const transfer = await deps.hcb.createTransfer(userId, {
      fromOrgId: account.sourceOrgId,
      toOrgSlug: HQ_ORG_SLUG,
      name: buildTransferName(target.month, target.paymentCode),
      amountCents: target.amountCents,
    });
    if (isFailedTransferStatus(transfer.status))
      throw new Error(`HCB ${transfer.status} the transfer.`);
    if (attemptId)
      await deps.store.updateAttempt(
        attemptId,
        transfer.status === "completed" ? "settled" : "submitted",
        {
          transferId: transfer.id,
          outgoingTxId: transfer.outgoingTransactionId,
        },
      );
    return { transferId: transfer.id, status: transfer.status };
  } catch (error) {
    if (attemptId) await deps.store.deleteAttempt(attemptId);
    throw error;
  }
}
