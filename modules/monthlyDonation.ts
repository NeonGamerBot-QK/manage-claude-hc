/**
 * Recurring ("monthly") HCB donations. HCB copies the donation message onto the first charge only,
 * so PAY- codes can't match later months. The donor name does carry over to every charge, so each
 * person's permanent code (their Claude Users record ID) goes there.
 */
import type { HcbDonation } from "./hcb";

/** A little over a month, so a charge that lands a few days late still counts as active. */
const ACTIVE_WINDOW_DAYS = 35;

/** The permanent marker identifying one person's monthly donation. */
export function buildSubscriptionTag(userId: string): string {
  return `[SUB-${userId}]`;
}

/**
 * Turns a one-off donation link into a monthly one tied to this person.
 * @param donationLink - The HQ org's donation page.
 * @returns The link with `monthly=true`, the amount (in cents) and the tagged donor name.
 */
export function buildMonthlyDonationUrl(
  donationLink: string,
  userId: string,
  email: string,
  amountUsd: number,
): string {
  const url = new URL(donationLink);
  const tag = buildSubscriptionTag(userId);
  url.searchParams.set("monthly", "true");
  url.searchParams.set("amount", String(Math.round(amountUsd * 100)));
  url.searchParams.set("email", email);
  url.searchParams.set("name", `${email.split("@")[0]} ${tag}`);
  url.searchParams.set("message", `Claude monthly for ${email} ${tag}`);
  url.searchParams.set("goods", "true");
  return url.toString();
}

/** This person's monthly charges at their current price, ignoring refunds. */
function listSubscriptionCharges(
  donations: HcbDonation[],
  userId: string,
  amountCents: number,
): HcbDonation[] {
  const tag = buildSubscriptionTag(userId);
  return donations.filter(
    (donation) =>
      donation.recurring &&
      !donation.refunded &&
      donation.amount_cents === amountCents &&
      // Exactly one tag, so one donation can't pay for several people.
      donation.donor.name.match(/\[SUB-[^\]]*\]/g)?.length === 1 &&
      donation.donor.name.includes(tag),
  );
}

/** The monthly charge that pays for `month` (e.g. "December 2026"), if one has arrived. */
export function findMonthlyDonation(
  donations: HcbDonation[],
  userId: string,
  amountCents: number,
  month: string,
): HcbDonation | undefined {
  return listSubscriptionCharges(donations, userId, amountCents).find(
    (donation) =>
      new Date(donation.date).toLocaleString("en-US", {
        month: "long",
        year: "numeric",
      }) === month,
  );
}

/** True if a charge arrived recently enough that the next one is still expected. */
export function hasActiveMonthlyDonation(
  donations: HcbDonation[],
  userId: string,
  amountCents: number,
  now: Date = new Date(),
): boolean {
  const cutoff = now.getTime() - ACTIVE_WINDOW_DAYS * 86_400_000;
  return listSubscriptionCharges(donations, userId, amountCents).some(
    (donation) => new Date(donation.date).getTime() >= cutoff,
  );
}
