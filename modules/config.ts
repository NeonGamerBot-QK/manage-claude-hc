// Test mode restricts all real side effects (billing reminders/demotions, HCB charge
// handling) to a single email, so we can safely dry-run against production data.
export const TEST_MODE = false;
export const TEST_EMAIL = "neon@hackclub.com";
// While TEST_MODE is on, every Slack DM the billing pipeline would send gets redirected
// here instead of the real recipient (see modules/slack.ts's sendSlackDm) — so admin-only
// features like the Home tab's manual payment-check buttons can be exercised against any
// real payee without actually messaging that person.
export const ADMIN_SLACK_ID = "U07L45W79E1";

// Dry run mode runs against full production data (unlike TEST_MODE) but suppresses real
// side effects — logs what would happen instead.
//   DRY_RUN=true — suppresses everything (Slack DMs, Airtable writes, demotions, invoice emails)
//   DRY_RUN=2    — Airtable writes/demotions/invoice emails still run for real, only Slack DMs are logged instead of sent
export const DRY_RUN = process.env.DRY_RUN === "true";
export const SKIP_SLACK = DRY_RUN || process.env.DRY_RUN === "2";

export const POLL_INTERVAL_MS = 60 * 1000; // poll HCB every minute
// The billing cycle itself runs once a week (see modules/billingSchedule.ts); this is just how
// often the bot checks whether a run is due.
export const BILLING_CHECK_INTERVAL_MS = 5 * 60 * 1000;
export const BILLING_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

// Per-seat monthly prices (USD). A Claude Users row's "premium" checkbox picks the rate.
export const SEAT_PRICE_USD = 8;
export const PREMIUM_SEAT_PRICE_USD = 40;

// Minimum age of a month's Payments record before "Late One" may be sent. Measured from the
// record's creation (not from the last run), so no restart, extra run, or record created outside
// the weekly cycle can skip ahead. Slightly under 7 days so the weekly run, which lands at ~7 days
// old, always clears it despite scheduling jitter. Late Two and deactivation follow on the next runs.
export const LATE_ONE_AFTER_DAYS = 6;

// The HCB org this bot polls for Claude charges/payments, and where member auto-pay sends money.
export const HQ_ORG_SLUG = "hq-claude-clearinghouse";

// Member auto-pay (see modules/autopay.ts): a pull that is declined or errors is retried no sooner
// than this after the previous attempt, and the third failed pull in a month deactivates the person.
export const AUTOPAY_MAX_FAILURES = 3;
export const AUTOPAY_RETRY_GAP_MS = 24 * 60 * 60 * 1000;

/**
 * Reads the DISABLE_BILLING switch, which stops the bot's scheduled billing runs and auto-pay
 * pulls. Payment detection, invites and manual admin actions keep working.
 * @param value - The raw environment variable.
 * @returns True for "true" or "1".
 */
export function parseDisableBilling(value: string | undefined): boolean {
  return value === "true" || value === "1";
}

export const DISABLE_BILLING = parseDisableBilling(process.env.DISABLE_BILLING);
