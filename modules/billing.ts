import {
  getRecords,
  getRecord,
  createRecords,
  updateRecords,
} from "./airtable";
import {
  generatePaymentCode,
  fetchExistingCodes,
  isInviteCode,
} from "./paymentCodes";
import { demoteToNoClaude } from "./claude";
import {
  buildMonthlyDonationUrl,
  findMonthlyDonation,
  hasActiveMonthlyDonation,
} from "./monthlyDonation";
import { sendSlackDm } from "./slack";
import {
  ADMIN_SLACK_ID,
  SEAT_PRICE_USD,
  PREMIUM_SEAT_PRICE_USD,
  LATE_ONE_AFTER_DAYS,
} from "./config";
import {
  TRANSFER_CATEGORY_NOTE,
  buildHcbTransferUrl,
  getHqBalanceCents,
  getHqDonationLink,
  getHqDonations,
  getHqPaymentTransactions,
  getHqTransactions,
  getTransferText,
  isAnthropicCharge,
} from "./hcb";
import type { HcbDonation, HcbTransaction, PaymentSource } from "./hcb";
import { listPaymentCodes } from "./paymentText";
import { LongTermStore, findCoveringPlan, findPlanPayment } from "./longTerm";
import type Airtable from "airtable";

const CLAUDE_USERS_TABLE =
  process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
const ORGS_TABLE = process.env.AIRTABLE_ORGS_TABLE ?? "Claude Paying Orgs";
const PAYMENTS_TABLE = process.env.AIRTABLE_PAYMENTS_TABLE ?? "Payments";
const PAYMENT_CODE_FIELD = "payment-id-confirmation";
// Tags the donor "name" field for human legibility when scanning the HCB ledger — no
// longer load-bearing for matching (see messageMatchesPayee), which uses the PAY- code
// embedded in the donation "message" field instead.
const DONATION_TAG = "[hq-claude-donation]";

// Paying orgs billing ignores entirely: a Claude User whose only orgs are listed here gets no
// payment records, DMs, late notices or deactivation. Billing is per person, so an org matters
// only for this skip list — everyone else is billed (and DMed) individually.
const SKIPPED_PAYEE_IDS = new Set([
  "reckH1GVrF8KIVLAR", // Nobody (not using claude)
]);

// Paying orgs whose members still get billed, but are never DMed about it (payment reminders,
// late notices, deactivation and auto-pay failure messages all go through payingSlackId).
const DM_SUPPRESSED_ORG_IDS = new Set([
  "recUDHwCkW4L3uumB", // HCB
]);

// A "payee" is one Claude User billed for their own seat: their own monthly amount, their own
// PAY- code and their own late/deactivation steps. Paying orgs no longer group the bill.
interface Payee {
  /** The Claude User's record ID. */
  id: string;
  /** The user's email; used in HCB payment messages and logs. */
  label: string;
  /** The user's own Slack ID, the only person billing DMs for this payee. Undefined when they have none or their org suppresses DMs. */
  payingSlackId: string | undefined;
  claudeUserIds: string[];
  claudeUserEmails: string[];
  amountDueMonthly: number;
  paymentIds: string[];
}

interface PaymentRecord {
  id: string;
  month: string;
  paid: boolean;
  paymentDate: string | undefined;
  txnId: string | undefined;
  lateOne: boolean;
  lateTwo: boolean;
  demoted: boolean;
  paymentCode: string | undefined;
  createdAt: Date;
}

interface PayeeOutcome {
  payee: Payee;
  updated: boolean;
  paid: boolean;
}

export interface MonthlyPaymentsSummary {
  month: string;
  updatedCount: number;
  paid: Payee[];
  missing: Payee[];
}

// Airtable names sometimes carry stray newlines/double spaces; they'd end up verbatim in HCB
// payment messages and Slack DMs, so collapse all whitespace runs to single spaces.
function cleanLabel(label: string): string {
  return label.replace(/\s+/g, " ").trim();
}

/** A Claude Users row reduced to what billing needs: who they are and what their seat costs. */
interface SeatUser {
  email: string;
  monthlyUsd: number;
  /** Claude access was removed (see deactivate); the seat no longer exists, so it isn't counted in stats. */
  deactivated: boolean;
}

// Premium is read only from the "premium" checkbox on the Claude Users table. The group's own
// "Amount Due Monthly" formula (Num Users × 8) is deliberately ignored: it can't see premium.
function toSeatUser(record: Airtable.Record<Airtable.FieldSet>): SeatUser {
  return {
    email: record.fields["Email"] as string,
    monthlyUsd: record.fields["premium"]
      ? PREMIUM_SEAT_PRICE_USD
      : SEAT_PRICE_USD,
    deactivated: Boolean(record.fields["account deactivated"]),
  };
}

/** Builds the payee for one Claude User: their own seat price, Slack ID and Payments links. */
function parseUserPayee(record: Airtable.Record<Airtable.FieldSet>): Payee {
  const seat = toSeatUser(record);
  const orgIds =
    (record.fields["Claude Paying Orgs"] as string[] | undefined) ?? [];
  const dmsSuppressed = orgIds.some((orgId) =>
    DM_SUPPRESSED_ORG_IDS.has(orgId),
  );
  return {
    id: record.id,
    label: seat.email,
    payingSlackId: dmsSuppressed
      ? undefined
      : (record.fields["Slack ID"] as string | undefined),
    claudeUserIds: [record.id],
    claudeUserEmails: [seat.email],
    amountDueMonthly: seat.monthlyUsd,
    paymentIds: (record.fields["Payments"] as string[]) ?? [],
  };
}

/** A user is billed unless every paying org they belong to is skipped (or they have none yet, e.g. a pending invite). */
function isBillableUser(record: Airtable.Record<Airtable.FieldSet>): boolean {
  const orgIds =
    (record.fields["Claude Paying Orgs"] as string[] | undefined) ?? [];
  return orgIds.some((orgId) => !SKIPPED_PAYEE_IDS.has(orgId));
}

/**
 * One payee per billable Claude User. Deactivated users have no seat left to bill, so they're
 * left out — except the one named by onlyEmail, so a scoped test run can still target them.
 */
function loadBillablePayees(
  userRecords: Airtable.Record<Airtable.FieldSet>[],
  onlyEmail?: string,
): Payee[] {
  return userRecords
    .filter(isBillableUser)
    .filter(
      (record) =>
        !record.fields["account deactivated"] ||
        record.fields["Email"] === onlyEmail,
    )
    .map(parseUserPayee);
}

function describePayee(payee: Payee): string {
  return `$${payee.amountDueMonthly}/mo for ${payee.label}`;
}

function parsePaymentRecord(
  record: Airtable.Record<Airtable.FieldSet>,
): PaymentRecord {
  return {
    id: record.id,
    month: record.fields["Month"] as string,
    paid: Boolean(record.fields["date of payment"]),
    paymentDate: record.fields["date of payment"] as string | undefined,
    txnId: record.fields["txn"] as string | undefined,
    lateOne: Boolean(record.fields["Late One "]),
    lateTwo: Boolean(record.fields["Late two"]),
    demoted: Boolean(record.fields["Demoted"]),
    paymentCode: record.fields[PAYMENT_CODE_FIELD] as string | undefined,
    createdAt: new Date(
      (record as unknown as { _rawJson: { createdTime: string } })._rawJson
        .createdTime,
    ),
  };
}

export function currentMonthLabel(): string {
  const now = new Date();
  return `${now.toLocaleString("en-US", { month: "long" })} ${now.getFullYear()}`;
}

// A couple of days before the 1st, to absorb timezone slop between our local "start of month"
// and HCB's timestamps — isSameMonth() does the real filtering once we have the data.
function paymentLookbackStart(): Date {
  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const beforeMonth = startOfMonth.getTime() - 2 * 24 * 60 * 60 * 1000;
  // Also reach back far enough to see last month's charge from a monthly donor.
  const lastCharge = now.getTime() - 40 * 24 * 60 * 60 * 1000;
  return new Date(Math.min(beforeMonth, lastCharge));
}

// Embeds the PAY-<code> marker in the donation message so messageMatchesPayee can find this
// donation later — it identifies this person's Payments record for the month.
function paymentCodesList(paymentCode: string | undefined): string {
  return paymentCode ? `PAY-${paymentCode}` : "";
}

function paymentCodesLabel(paymentCode: string | undefined): string {
  const codes = paymentCodesList(paymentCode);
  return codes ? ` (${codes})` : "";
}

async function buildDonationUrl(
  payee: Payee,
  leadPayeeEmail: string,
  month: string,
  paymentCode: string | undefined,
): Promise<string> {
  const baseLink = await getHqDonationLink();
  const url = new URL(baseLink);
  const localPart = leadPayeeEmail.split("@")[0];

  url.searchParams.set(
    "message",
    `Claude payment for ${payee.label} — ${month}${paymentCodesLabel(paymentCode)}`,
  );
  url.searchParams.set("goods", "true");
  url.searchParams.set(
    "amount",
    String(Math.round(payee.amountDueMonthly * 100)),
  );
  url.searchParams.set("email", leadPayeeEmail);
  url.searchParams.set("name", `${localPart} ${DONATION_TAG}`);
  return url.toString();
}

function buildDisbursementUrl(
  payee: Payee,
  month: string,
  paymentCode: string | undefined,
): string {
  // The message is just the same PAY- code the donation link embeds (nothing else, to keep
  // it short) — findTransferMatch requires this code to actually count a transfer as payment.
  return buildHcbTransferUrl(
    Math.round(payee.amountDueMonthly * 100),
    paymentCodesList(paymentCode),
  );
}

/** DMs the payee (one Claude User) about their own bill. */
async function notify(
  payee: Payee,
  month: string,
  headline: string,
  paymentCode: string | undefined,
  skipSlack = false,
): Promise<void> {
  if (!payee.payingSlackId) {
    console.warn(
      `[billing] ${payee.label}: no Slack ID on file (or DMs suppressed for their org), skipping DM`,
    );
    return;
  }
  const donationLink = await buildDonationUrl(
    payee,
    payee.label,
    month,
    paymentCode,
  );
  const disbursementLink = buildDisbursementUrl(payee, month, paymentCode);
  const disbursementLine = `\n*Already have your own HCB org?* <${disbursementLink}|Transfer here instead>\n${TRANSFER_CATEGORY_NOTE}`;
  const message = `${headline}\n\n*Amount owed:* ${describePayee(payee)}\n<${donationLink}|Donate here>${disbursementLine}\n\n*if someone else pays for you forward this message to them*`;

  if (skipSlack) {
    console.log(
      `[billing] DRY RUN — would DM ${payee.payingSlackId} (${payee.label}):\n${message}`,
    );
    return;
  }
  await sendSlackDm(payee.payingSlackId, message);
  // Follow-up message so the pay code stands out and is easy to copy.
  if (paymentCode) {
    await sendSlackDm(payee.payingSlackId, buildPayCodeCallout(paymentCode));
  }
}

/** Bold Slack callout that highlights the PAY- code (sent as its own message under the payment links). */
export function buildPayCodeCallout(paymentCode: string): string {
  return `*:siren-real: :arrow_right: PAY-${paymentCode} :arrow_left: :siren-real:*`;
}

/**
 * Picks the Payments record that settles this person's bill for `month`.
 *  1. Their own monthly record (they are its only person) always wins.
 *  2. An older record shared by a whole group only counts once it's paid, so someone covered
 *     by a group payment made before billing went per-person isn't chased again.
 *  3. A PAID invite-seat record (INV code) for the month counts too: the invitee just paid for
 *     this month's seat, so creating a PAY- record would bill them twice. An unpaid invite
 *     record is never the monthly bill.
 * Pure (no Airtable calls) so it can be unit tested.
 */
export function selectMonthPayment(
  records: Airtable.Record<Airtable.FieldSet>[],
  month: string,
): PaymentRecord | undefined {
  const forMonth = records.filter((r) => r.fields["Month"] === month);
  const monthly = forMonth.filter(
    (r) => !isInviteCode(r.fields[PAYMENT_CODE_FIELD]),
  );

  const own = monthly.find(
    (r) => ((r.fields["person"] as string[] | undefined) ?? []).length === 1,
  );
  if (own) return parsePaymentRecord(own);

  const paidGroupRecord = monthly
    .map(parsePaymentRecord)
    .find((payment) => payment.paid);
  if (paidGroupRecord) return paidGroupRecord;

  return forMonth
    .filter((r) => isInviteCode(r.fields[PAYMENT_CODE_FIELD]))
    .map(parsePaymentRecord)
    .find((payment) => payment.paid);
}

async function findPaymentForMonth(
  payee: Payee,
  month: string,
): Promise<PaymentRecord | undefined> {
  const records = await Promise.all(
    payee.paymentIds.map((id) => getRecord(PAYMENTS_TABLE, id)),
  );
  return selectMonthPayment(records, month);
}

function isSameMonth(dateStr: string, month: string): boolean {
  const d = new Date(dateStr);
  return (
    `${d.toLocaleString("en-US", { month: "long" })} ${d.getFullYear()}` ===
    month
  );
}

// Donors can type anything into HCB's freeform donor "name" field, so matching on it was
// a fuzzy substring guess. Instead we embed a structured PAY-<code> marker into the donation
// "message" field ourselves (see buildDonationUrl) and match on that: it's this month's
// Payments record code (only exists once that record's been created — see createPaymentRecord).
function messageMatchesPayee(
  message: string,
  paymentCode: string | undefined,
): boolean {
  // Only one code allowed: a message listing several people's codes must not pay for each of them.
  const codes = listPaymentCodes(message);
  return codes.length === 1 && codes[0] === paymentCode;
}

// Matches a donation made via the hq-claude-clearinghouse donation page: the amount must
// match exactly, in the right month, with the payee's own PAY- code embedded in the
// donation message — no leniency, a donation that doesn't carry the code never counts.
export function findDonationMatch(
  payee: Payee,
  month: string,
  donations: HcbDonation[],
  paymentCode: string | undefined,
  usedPaymentIds: ReadonlySet<string> = new Set(),
): HcbDonation | undefined {
  const expectedCents = Math.round(payee.amountDueMonthly * 100);
  return donations.find(
    (d) =>
      !d.refunded &&
      !usedPaymentIds.has(d.id) &&
      d.amount_cents === expectedCents &&
      isSameMonth(d.date, month) &&
      messageMatchesPayee(d.message, paymentCode),
  );
}

// Matches an incoming disbursement transfer (the source org may or may not be known —
// see buildDisbursementUrl): same rule as donations — amount + month + the payee's own
// PAY- code embedded in the transfer memo is required, not just an amount coincidence.
export function findTransferMatch(
  payee: Payee,
  month: string,
  transactions: HcbTransaction[],
  paymentCode: string | undefined,
  usedPaymentIds: ReadonlySet<string> = new Set(),
): HcbTransaction | undefined {
  const expectedCents = Math.round(payee.amountDueMonthly * 100);
  return transactions.find(
    (t) =>
      t.type === "transfer" &&
      !usedPaymentIds.has(t.id) &&
      t.amount_cents === expectedCents &&
      isSameMonth(t.date, month) &&
      messageMatchesPayee(getTransferText(t), paymentCode),
  );
}

// Airtable's "date of payment" field only accepts a bare YYYY-MM-DD, but HCB's donation
// dates come back as full ISO timestamps (e.g. "2026-07-21T21:36:33Z") — truncate here so
// every caller gets a value Airtable will actually accept.
function toDateOnly(isoDate: string): string {
  return isoDate.slice(0, 10);
}

interface DetectedPayment {
  id: string;
  date: string;
  // Only set when matched via a donation (not a transfer) — lets the caller check
  // whether the donation's PAY-code names an existing (but not-yet-assigned) Payments
  // row it should adopt, instead of creating a duplicate. See findAdoptablePaymentRecord.
  donationMessage?: string;
}

async function detectPayment(
  payee: Payee,
  month: string,
  donations: HcbDonation[],
  transactions: HcbTransaction[],
  paymentCode: string | undefined,
  usedPaymentIds: Set<string>,
): Promise<DetectedPayment | undefined> {
  // Prepaid months need no new payment: point at the one that paid the whole plan.
  const plan = await findCoveringPlan(payee.id, month);
  if (plan) return { id: plan.txnId!, date: plan.paidDate! };

  // Each match is claimed with no await in between, so two payees checked at once can't share it.
  const transfer = findTransferMatch(
    payee,
    month,
    transactions,
    paymentCode,
    usedPaymentIds,
  );
  if (transfer) {
    usedPaymentIds.add(transfer.id);
    return { id: transfer.id, date: toDateOnly(transfer.date) };
  }

  const donation = findDonationMatch(
    payee,
    month,
    donations,
    paymentCode,
    usedPaymentIds,
  );
  if (donation) {
    usedPaymentIds.add(donation.id);
    return {
      id: donation.id,
      date: toDateOnly(donation.date),
      donationMessage: donation.message,
    };
  }

  const monthly = findMonthlyDonation(
    donations.filter((d) => !usedPaymentIds.has(d.id)),
    payee.id,
    Math.round(payee.amountDueMonthly * 100),
    month,
  );
  if (monthly) {
    usedPaymentIds.add(monthly.id);
    return { id: monthly.id, date: toDateOnly(monthly.date) };
  }

  return undefined;
}

/**
 * HCB payment IDs already recorded against someone, so one payment can't be counted again.
 * @returns The "txn" of every Payments record.
 */
async function fetchUsedPaymentIds(): Promise<Set<string>> {
  return fetchExistingCodes(PAYMENTS_TABLE, "txn");
}

/** Pulls the digits out of a "PAY-1234" / "REC-1234" style marker in a donation message. */
function extractCode(
  prefix: "PAY" | "REC",
  message: string,
): string | undefined {
  return message.match(new RegExp(`${prefix}-(\\w+)`))?.[1];
}

// A donation's PAY-code might name a Payments row that already exists in Airtable but was
// never linked to this payee/month — e.g. a placeholder row someone pre-created with just
// a code. We adopt that row (link payee + set month) instead of creating a duplicate, but
// only if it's still unassigned (no Month set) — a row that's already tied to a month is
// someone else's completed record, and a stray code match there should never overwrite it.
async function findAdoptablePaymentRecord(
  donationMessage: string,
): Promise<Airtable.Record<Airtable.FieldSet> | undefined> {
  const code = extractCode("PAY", donationMessage);
  if (!code) return undefined;

  const matches = await getRecords(PAYMENTS_TABLE, {
    filterByFormula: `{${PAYMENT_CODE_FIELD}} = "${code}"`,
  });
  return matches.find((r) => !r.fields["Month"]);
}

async function adoptExistingPaymentRecord(
  record: Airtable.Record<Airtable.FieldSet>,
  payee: Payee,
  month: string,
  detected: DetectedPayment,
  dryRun: boolean,
  skipSlack: boolean,
): Promise<void> {
  const paymentCode = record.fields[PAYMENT_CODE_FIELD] as string;
  const existingPersonIds = (record.fields["person"] as string[]) ?? [];
  const fields: Airtable.FieldSet = {
    Month: month,
    person: [...new Set([...existingPersonIds, ...payee.claudeUserIds])],
    "date of payment": detected.date,
    txn: detected.id,
  };

  if (dryRun) {
    console.log(
      `[billing] DRY RUN — would attach existing payment record ${record.id} (${paymentCode}) to ${payee.label} for ${month}`,
    );
  } else {
    await updateRecords(PAYMENTS_TABLE, [{ id: record.id, fields }]);
    console.log(
      `[billing] ${payee.label}: attached existing payment record ${record.id} (${paymentCode}) for ${month}`,
    );
  }

  await notify(
    payee,
    month,
    `Thanks! We found your Claude payment for *${month}* and marked it paid.`,
    paymentCode,
    skipSlack,
  );
}

async function createPaymentRecord(
  payee: Payee,
  month: string,
  detected: { id: string; date: string } | undefined,
  existingPaymentCodes: Set<string>,
  dryRun = false,
  skipSlack = dryRun,
): Promise<void> {
  const paymentCode = generatePaymentCode(existingPaymentCodes);
  const fields: Airtable.FieldSet = {
    Month: month,
    person: payee.claudeUserIds,
    [PAYMENT_CODE_FIELD]: paymentCode,
  };
  if (detected) {
    fields["date of payment"] = detected.date;
    fields["txn"] = detected.id;
  }

  if (dryRun) {
    console.log(
      `[billing] DRY RUN — would create ${month} payment record for ${payee.label} (${paymentCode})`,
    );
  } else {
    await createRecords(PAYMENTS_TABLE, [fields]);
  }

  if (detected) {
    console.log(
      `[billing] ${payee.label}: ${dryRun ? "would create" : "created"} ${month} payment record, already paid via ${detected.id}`,
    );
    await notify(
      payee,
      month,
      `Thanks! We found your Claude payment for *${month}* and marked it paid.`,
      paymentCode,
      skipSlack,
    );
    return;
  }

  console.log(
    `[billing] ${payee.label}: ${dryRun ? "would create" : "created"} ${month} payment record`,
  );
  await notify(
    payee,
    month,
    `Hey! We just started tracking your Claude payment for *${month}* — no payment is on file yet, so make sure you're paid up to keep your Claude access.`,
    paymentCode,
    skipSlack,
  );
}

// Marks the next late step (Late One, then Late two) and returns the resulting state.
async function escalateLate(
  payee: Payee,
  payment: PaymentRecord,
  month: string,
  dryRun = false,
  skipSlack = dryRun,
): Promise<PaymentRecord> {
  if (!payment.lateOne) {
    if (dryRun) {
      console.log(
        `[billing] DRY RUN — would mark Late One for ${payee.label} (${month})`,
      );
    } else {
      await updateRecords(PAYMENTS_TABLE, [
        { id: payment.id, fields: { "Late One ": true } },
      ]);
      console.log(`[billing] ${payee.label}: marked Late One for ${month}`);
    }
    await notify(
      payee,
      month,
      `First late notice: we still don't have a payment on file for Claude for *${month}*. Please pay soon to avoid losing access.`,
      payment.paymentCode,
      skipSlack,
    );
    return { ...payment, lateOne: true };
  }

  if (!payment.lateTwo) {
    if (dryRun) {
      console.log(
        `[billing] DRY RUN — would mark Late two for ${payee.label} (${month})`,
      );
    } else {
      await updateRecords(PAYMENTS_TABLE, [
        { id: payment.id, fields: { "Late two": true } },
      ]);
      console.log(`[billing] ${payee.label}: marked Late two for ${month}`);
    }
    await notify(
      payee,
      month,
      `Second late notice: your Claude payment for *${month}* is still missing. One more missed check-in and your Claude access will be deactivated.`,
      payment.paymentCode,
      skipSlack,
    );
    return { ...payment, lateTwo: true };
  }

  return payment;
}

/**
 * DMs the admin that a group was deactivated and that its members' Claude seats need
 * removing. Seats that auto-demotion already pulled are listed separately from the ones
 * that still need manual removal (demoteToNoClaude has DMed the reason for those).
 */
async function notifyAdminDeactivated(
  payee: Payee,
  month: string,
  demoted: boolean[],
  skipSlack: boolean,
): Promise<void> {
  const removed = payee.claudeUserEmails.filter((_, i) => demoted[i]);
  const toRemove = payee.claudeUserEmails.filter((_, i) => !demoted[i]);

  const lines = [
    `🚫 *${payee.label}* was deactivated for a missing *${month}* payment.`,
  ];
  if (toRemove.length > 0)
    lines.push(
      `*Remove their Claude seat(s) manually:*\n${toRemove.map((e) => `• ${e}`).join("\n")}`,
    );
  if (removed.length > 0)
    lines.push(
      `_Seat(s) already removed automatically:_\n${removed.map((e) => `• ${e}`).join("\n")}`,
    );
  const message = lines.join("\n\n");

  if (skipSlack) {
    console.log(`[billing] DRY RUN — would DM admin:\n${message}`);
    return;
  }
  await sendSlackDm(ADMIN_SLACK_ID, message);
}

async function deactivate(
  payee: Payee,
  payment: PaymentRecord,
  month: string,
  dryRun = false,
  skipSlack = dryRun,
): Promise<void> {
  if (dryRun) {
    console.log(
      `[billing] DRY RUN — would deactivate Claude access for ${payee.label} (missing ${month} payment)`,
    );
  } else {
    const demoted = await Promise.all(
      payee.claudeUserIds.map((id) => demoteToNoClaude(id)),
    );
    await updateRecords(PAYMENTS_TABLE, [
      { id: payment.id, fields: { Demoted: true } },
    ]);
    await updateRecords(
      CLAUDE_USERS_TABLE,
      payee.claudeUserIds.map((id) => ({
        id,
        fields: { "account deactivated": true },
      })),
    );
    // After the writes: if one throws, the next run retries the whole deactivation, and
    // we don't want the admin DMed twice for it.
    await notifyAdminDeactivated(payee, month, demoted, skipSlack);
    console.log(
      `[billing] ${payee.label}: deactivated Claude access for missing ${month} payment`,
    );
  }
  await notify(
    payee,
    month,
    `Your Claude access has been deactivated due to a missing payment for *${month}*. Contact neon to restore access once you're paid up.`,
    payment.paymentCode,
    skipSlack,
  );
}

async function processPayee(
  rawPayee: Payee,
  month: string,
  donations: HcbDonation[],
  transactions: HcbTransaction[],
  existingPaymentCodes: Set<string>,
  usedPaymentIds: Set<string>,
  dryRun = false,
  skipSlack = dryRun,
): Promise<PayeeOutcome | undefined> {
  if (rawPayee.claudeUserIds.length === 0) return undefined;

  const payee: Payee = rawPayee;
  // Their next charge may land later in the month, so don't chase them in the meantime.
  const isMonthlyDonor = hasActiveMonthlyDonation(
    donations,
    payee.id,
    Math.round(payee.amountDueMonthly * 100),
  );

  let payment = await findPaymentForMonth(payee, month);

  if (!payment) {
    // No Payments record linked to this payee for this month yet, so there's no
    // PAY-code to match against — only the payee's own stable REC-code can identify a
    // donation made ahead of time.
    const detected = await detectPayment(
      payee,
      month,
      donations,
      transactions,
      undefined,
      usedPaymentIds,
    );

    const adoptable = detected?.donationMessage
      ? await findAdoptablePaymentRecord(detected.donationMessage)
      : undefined;
    if (adoptable) {
      await adoptExistingPaymentRecord(
        adoptable,
        payee,
        month,
        detected!,
        dryRun,
        skipSlack,
      );
    } else {
      await createPaymentRecord(
        payee,
        month,
        detected,
        existingPaymentCodes,
        dryRun,
        skipSlack || isMonthlyDonor,
      );
    }
    return { payee, updated: true, paid: Boolean(detected) };
  }

  let recordUpdated = false;

  if (!payment.paid) {
    const detected = await detectPayment(
      payee,
      month,
      donations,
      transactions,
      payment.paymentCode,
      usedPaymentIds,
    );
    if (detected) {
      if (dryRun) {
        console.log(
          `[billing] DRY RUN — would mark payment ${detected.id} detected for ${payee.label} (${month})`,
        );
      } else {
        await updateRecords(PAYMENTS_TABLE, [
          {
            id: payment.id,
            fields: { "date of payment": detected.date, txn: detected.id },
          },
        ]);
        console.log(
          `[billing] ${payee.label}: detected payment ${detected.id} for ${month}`,
        );
      }
      payment = { ...payment, paid: true };
      recordUpdated = true;
    }
  }

  if (payment.paid) {
    console.log(`[billing] ${payee.label}: paid for ${month}`);
    return { payee, updated: recordUpdated, paid: true };
  }

  if (payment.demoted) return { payee, updated: false, paid: false };
  if (isMonthlyDonor) {
    console.log(
      `[billing] ${payee.label}: waiting on their monthly donation for ${month}`,
    );
    return { payee, updated: recordUpdated, paid: false };
  }

  // One escalation step per run at most. Only "Late One" waits until the record is old enough;
  // gating on age is what guarantees it can never land an hour after a record was created, whatever
  // triggers the run. "Late two" and deactivation have no age gate: each lands on the very next run
  // after the step before it.
  const ageDays = (Date.now() - payment.createdAt.getTime()) / 86_400_000;
  const bothLateSent = payment.lateOne && payment.lateTwo;
  const requiredAgeDays = !payment.lateOne ? LATE_ONE_AFTER_DAYS : 0;

  if (ageDays < requiredAgeDays) {
    console.log(
      `[billing] ${payee.label}: unpaid for ${month}, next step not due yet (record is ${ageDays.toFixed(1)}d old, needs ${requiredAgeDays}d)`,
    );
    return { payee, updated: recordUpdated, paid: false };
  }

  if (bothLateSent) {
    await deactivate(payee, payment, month, dryRun, skipSlack);
  } else {
    await escalateLate(payee, payment, month, dryRun, skipSlack);
  }
  recordUpdated = true;

  return { payee, updated: recordUpdated, paid: false };
}

/**
 * Every time a linked transaction resolves to a real payment source, record it —
 * a "Transfer from X" names the HCB org that's actually paying and gets written to
 * the org's "HCB Source Org" field (never overwriting an already-curated value); a
 * "Donation from X" is a personal donor, not an HCB org, so there's nothing to set
 * there — just note it for whoever's watching the script run.
 */
export async function recordHcbSourceOrg(
  orgId: string,
  orgLabel: string,
  source: PaymentSource | undefined,
): Promise<void> {
  if (!source) return;

  if (source.kind === "donation") {
    console.log(
      `Linked transaction is a personal donation from "${source.name}" — not an HCB org, leaving "HCB Source Org" as-is.`,
    );
    return;
  }

  const orgRecord = await getRecord(ORGS_TABLE, orgId);
  if (orgRecord.fields["HCB Source Org"]) {
    console.log(
      `"${orgLabel}" already has an "HCB Source Org" on file — leaving it as "${orgRecord.fields["HCB Source Org"]}".`,
    );
    return;
  }

  await updateRecords(ORGS_TABLE, [
    { id: orgId, fields: { "HCB Source Org": source.name } },
  ]);
  console.log(`Set "HCB Source Org" for "${orgLabel}" to "${source.name}".`);
}

export interface PaymentHistoryEntry {
  month: string;
  paid: boolean;
  paymentDate: string | undefined;
  txnId: string | undefined;
  lateOne: boolean;
  lateTwo: boolean;
  demoted: boolean;
}

export interface PaymentHistory {
  payeeLabel: string;
  amountDueMonthly: number;
  // Most recent month first.
  entries: PaymentHistoryEntry[];
}

// "September 2026" -> a timestamp, so history entries can be sorted newest-first —
// Payments records don't carry a real date field, just this human label.
function monthSortKey(month: string): number {
  const [monthName, year] = month.split(" ");
  return new Date(`${monthName} 1, ${year}`).getTime();
}

/**
 * Looks up the Claude payment history for whoever's Slack ID this is — used by the
 * Slack app's Home tab so a user can see their own pay status without anyone having to look it
 * up in Airtable. Returns undefined if this Slack ID isn't linked to a Claude User record, or
 * that user isn't billed (no paying org yet, or only a skipped one).
 */
export async function getPaymentHistoryForSlackUser(
  slackId: string,
): Promise<PaymentHistory[] | undefined> {
  const userRecords = await getRecords(CLAUDE_USERS_TABLE, {
    filterByFormula: `{Slack ID} = "${slackId}"`,
  });
  if (userRecords.length > 1) {
    // A Slack ID should map to exactly one Claude User record — more than one means
    // an Airtable data mistake (two people's records pointing at the same Slack
    // account), not a real multi-account scenario. We still pick one below so the
    // Home tab shows *something*, but whichever isn't picked is silently unreachable
    // by Slack DMs until someone fixes the "Slack ID" field on the extra record(s).
    const emails = userRecords.map((r) => r.fields["Email"]).join(", ");
    console.warn(
      `[billing] Slack ID ${slackId} matches ${userRecords.length} Claude User records (${emails}) — Airtable data needs fixing.`,
    );
  }
  const userRecord = userRecords[0];
  if (!userRecord || !isBillableUser(userRecord)) return undefined;

  const payee = parseUserPayee(userRecord);
  const paymentRecords = await Promise.all(
    payee.paymentIds.map((id) => getRecord(PAYMENTS_TABLE, id)),
  );
  // Invite-seat payments (see invites.ts) aren't monthly bills. A record shared by a whole
  // group (from before billing went per-person) only shows once paid, same as findPaymentForMonth.
  const entries = paymentRecords
    .filter(
      (record) =>
        record.fields["Month"] &&
        !isInviteCode(record.fields[PAYMENT_CODE_FIELD]),
    )
    .filter(
      (record) =>
        ((record.fields["person"] as string[] | undefined) ?? []).length ===
          1 || record.fields["date of payment"],
    )
    .map(parsePaymentRecord)
    .sort((a, b) => monthSortKey(b.month) - monthSortKey(a.month));

  return [
    {
      payeeLabel: payee.label,
      amountDueMonthly: payee.amountDueMonthly,
      entries,
    },
  ];
}

export async function checkMonthlyPayments(
  onlyEmail?: string,
  dryRun = false,
  skipSlack = dryRun,
): Promise<MonthlyPaymentsSummary | undefined> {
  // The caller decides *when* billing runs (see index.ts / billingSchedule.ts); this just does
  // the work. Scoping to a single email is index.ts's TEST_MODE plumbed through as TEST_EMAIL.
  // Payment matching (see findDonationMatch/findTransferMatch) always requires the exact amount
  // plus the payee's own PAY- code, scoped or not.
  const modeLabel = dryRun
    ? " (DRY RUN)"
    : skipSlack
      ? " (Slack DMs suppressed)"
      : "";
  console.log(`[billing] Running monthly payment check${modeLabel}`);
  const userRecords = await getRecords(CLAUDE_USERS_TABLE);
  let payees = loadBillablePayees(userRecords, onlyEmail);

  if (onlyEmail) {
    payees = payees.filter((p) => p.label === onlyEmail);
    console.log(
      `[billing] TEST MODE — restricting to ${onlyEmail} (${payees.length} match)`,
    );
  }

  const month = currentMonthLabel();
  const since = paymentLookbackStart();
  const [donations, transactions, existingPaymentCodes, usedPaymentIds] =
    await Promise.all([
      getHqDonations(since),
      getHqPaymentTransactions(since),
      fetchExistingCodes(PAYMENTS_TABLE, PAYMENT_CODE_FIELD),
      fetchUsedPaymentIds(),
    ]);
  const outcomes = (
    await Promise.all(
      payees.map((p) =>
        processPayee(
          p,
          month,
          donations,
          transactions,
          existingPaymentCodes,
          usedPaymentIds,
          dryRun,
          skipSlack,
        ),
      ),
    )
  ).filter((o): o is PayeeOutcome => o !== undefined);
  console.log(
    `[billing] Done — processed ${payees.length} payees for ${month}`,
  );

  return {
    month,
    updatedCount: outcomes.filter((o) => o.updated).length,
    paid: outcomes.filter((o) => o.paid).map((o) => o.payee),
    missing: outcomes.filter((o) => !o.paid).map((o) => o.payee),
  };
}

/**
 * Lightweight, frequent counterpart to checkMonthlyPayments: marks this month's existing unpaid
 * Payments records as paid when a matching HCB payment has arrived. It never creates records,
 * sends DMs, or escalates late/demotion steps — those stay on the weekly billing cycle.
 * @param dryRun - Log what would be recorded instead of writing to Airtable.
 * @returns the labels of the payees whose payment was just recorded.
 */
export async function recordDetectedPayments(
  dryRun = false,
): Promise<string[]> {
  const payees = loadBillablePayees(await getRecords(CLAUDE_USERS_TABLE));

  const month = currentMonthLabel();

  // Only payees with an unpaid, not-yet-demoted record need an HCB lookup; skip the fetch otherwise.
  const unpaid: { payee: Payee; payment: PaymentRecord }[] = [];
  for (const payee of payees) {
    const payment = await findPaymentForMonth(payee, month);
    if (payment && !payment.paid && !payment.demoted)
      unpaid.push({ payee, payment });
  }
  if (unpaid.length === 0) return [];

  const since = paymentLookbackStart();
  const [donations, transactions, usedPaymentIds] = await Promise.all([
    getHqDonations(since),
    getHqPaymentTransactions(since),
    fetchUsedPaymentIds(),
  ]);

  const recorded: string[] = [];
  const stillUnpaid: typeof unpaid = [];
  for (const entry of unpaid) {
    const { payee, payment } = entry;
    try {
      const detected = await detectPayment(
        payee,
        month,
        donations,
        transactions,
        payment.paymentCode,
        usedPaymentIds,
      );
      if (!detected) {
        stillUnpaid.push(entry);
        continue;
      }

      await recordDetectedPayment(payee, payment, detected, month, dryRun);
      recorded.push(payee.label);
    } catch (err) {
      console.error(
        `[billing] failed to check payment for ${payee.label}:`,
        err,
      );
    }
  }

  // Whoever is left may have been covered by one transfer paying for several people at once.
  for (const { transfer, members } of findBulkTransferMatches(
    stillUnpaid,
    month,
    transactions.filter((tx) => !usedPaymentIds.has(tx.id)),
  )) {
    const detected = { id: transfer.id, date: toDateOnly(transfer.date) };
    for (const { payee, payment } of members) {
      try {
        await recordDetectedPayment(payee, payment, detected, month, dryRun);
        recorded.push(payee.label);
      } catch (err) {
        console.error(
          `[billing] failed to record bulk payment for ${payee.label}:`,
          err,
        );
      }
    }
  }
  return recorded;
}

/** Writes a detected payment's date and txn onto the payee's Payments record (or logs it on a dry run). */
async function recordDetectedPayment(
  payee: Payee,
  payment: PaymentRecord,
  detected: { id: string; date: string },
  month: string,
  dryRun: boolean,
): Promise<void> {
  if (dryRun) {
    console.log(
      `[billing] DRY RUN — would mark payment ${detected.id} detected for ${payee.label} (${month})`,
    );
    return;
  }
  await updateRecords(PAYMENTS_TABLE, [
    {
      id: payment.id,
      fields: { "date of payment": detected.date, txn: detected.id },
    },
  ]);
  console.log(
    `[billing] ${payee.label}: detected payment ${detected.id} for ${month}`,
  );
}

// One transfer can pay for several people at once: its memo/reason/comments list many PAY- codes
// and its amount is their combined bill. To count it we require 2+ unpaid payees' codes in the
// text AND their amounts to add up to the transfer exactly — so a partial or wrong-sized
// transfer never marks anyone paid. Codes for people who are already paid (or aren't billed
// individually, like shared group records) are simply ignored.
function findBulkTransferMatches(
  unpaid: { payee: Payee; payment: PaymentRecord }[],
  month: string,
  transactions: HcbTransaction[],
): {
  transfer: HcbTransaction;
  members: { payee: Payee; payment: PaymentRecord }[];
}[] {
  const matches: {
    transfer: HcbTransaction;
    members: { payee: Payee; payment: PaymentRecord }[];
  }[] = [];
  const claimedPaymentIds = new Set<string>();

  for (const transfer of transactions) {
    if (transfer.type !== "transfer" || !isSameMonth(transfer.date, month))
      continue;

    const codesInText = new Set(
      [...getTransferText(transfer).matchAll(/PAY-(\w+)/g)].map(
        (match) => match[1],
      ),
    );
    const members = unpaid.filter(
      ({ payment }) =>
        payment.paymentCode &&
        codesInText.has(payment.paymentCode) &&
        !claimedPaymentIds.has(payment.id),
    );
    if (members.length < 2) continue;

    const totalCents = members.reduce(
      (sum, { payee }) => sum + Math.round(payee.amountDueMonthly * 100),
      0,
    );
    if (totalCents !== transfer.amount_cents) continue;

    members.forEach(({ payment }) => claimedPaymentIds.add(payment.id));
    matches.push({ transfer, members });
  }
  return matches;
}

export interface ClaudeStats {
  month: string;
  /** People with an active Claude seat, and how many of them have paid. */
  seatsTotal: number;
  seatsPaid: number;
  premiumSeats: number;
  standardSeats: number;
  /** What every seat costs this month vs what has been paid so far (USD). */
  expectedUsd: number;
  collectedUsd: number;
  /** Unpaid people by how far billing has escalated. */
  unpaidNotFlagged: number;
  unpaidLateOne: number;
  unpaidLateTwo: number;
  /** People whose Claude access was removed — left out of every seat and dollar figure above. */
  deactivatedPeople: number;
  pendingInvites: number;
  /** HCB figures; undefined when HCB couldn't be reached (the rest of the stats still render). */
  hcbBalanceUsd: number | undefined;
  anthropicChargedUsd: number | undefined;
  generatedAt: Date;
}

const STATS_CACHE_MS = 60 * 1000;
let cachedStats: { stats: ClaudeStats; expiresAt: number } | undefined;

/**
 * Aggregate, anonymous stats for this month — safe to show to anyone (no emails, names or
 * per-person details leave this function). Read-only: never writes to Airtable or DMs anyone.
 * Cached briefly because it's served to every viewer who opens the stats page.
 */
export async function getClaudeStats(): Promise<ClaudeStats> {
  if (cachedStats && cachedStats.expiresAt > Date.now())
    return cachedStats.stats;

  const month = currentMonthLabel();
  const monthStart = new Date(
    new Date().getFullYear(),
    new Date().getMonth(),
    1,
  );

  const [userRecords, paymentRecords, hcbBalanceUsd, anthropicChargedUsd] =
    await Promise.all([
      getRecords(CLAUDE_USERS_TABLE),
      getRecords(PAYMENTS_TABLE, { filterByFormula: `{Month} = "${month}"` }),
      getHqBalanceCents().then(
        (cents) => cents / 100,
        () => undefined,
      ),
      getHqTransactions(monthStart).then(
        (txs) =>
          txs
            .filter(isAnthropicCharge)
            .reduce((total, tx) => total - tx.amount_cents, 0) / 100,
        () => undefined,
      ),
    ]);

  // This month's bill per person. Invite-seat rows share the month but aren't monthly bills.
  // A person's own record wins; a record shared by a whole group (from before billing went
  // per-person) only counts for its people once paid.
  const monthlyByPerson = new Map<string, PaymentRecord>();
  let pendingInvites = 0;
  for (const record of paymentRecords) {
    if (isInviteCode(record.fields[PAYMENT_CODE_FIELD])) {
      if (!record.fields["date of payment"]) pendingInvites++;
      continue;
    }
    const people = (record.fields["person"] as string[] | undefined) ?? [];
    const payment = parsePaymentRecord(record);
    const [onlyPersonId] = people;
    if (people.length === 1 && onlyPersonId)
      monthlyByPerson.set(onlyPersonId, payment);
    else if (payment.paid)
      for (const personId of people)
        if (!monthlyByPerson.has(personId))
          monthlyByPerson.set(personId, payment);
  }

  const stats: ClaudeStats = {
    month,
    seatsTotal: 0,
    seatsPaid: 0,
    premiumSeats: 0,
    standardSeats: 0,
    expectedUsd: 0,
    collectedUsd: 0,
    unpaidNotFlagged: 0,
    unpaidLateOne: 0,
    unpaidLateTwo: 0,
    deactivatedPeople: 0,
    pendingInvites,
    hcbBalanceUsd,
    anthropicChargedUsd,
    generatedAt: new Date(),
  };

  for (const record of userRecords.filter(isBillableUser)) {
    const seat = toSeatUser(record);
    if (seat.deactivated) {
      stats.deactivatedPeople++;
      continue;
    }

    stats.seatsTotal++;
    stats.expectedUsd += seat.monthlyUsd;
    if (seat.monthlyUsd === PREMIUM_SEAT_PRICE_USD) stats.premiumSeats++;
    else stats.standardSeats++;

    const payment = monthlyByPerson.get(record.id);
    if (payment?.paid) {
      stats.seatsPaid++;
      stats.collectedUsd += seat.monthlyUsd;
    } else if (payment?.lateTwo) stats.unpaidLateTwo++;
    else if (payment?.lateOne) stats.unpaidLateOne++;
    else stats.unpaidNotFlagged++;
  }

  cachedStats = { stats, expiresAt: Date.now() + STATS_CACHE_MS };
  return stats;
}

export interface PayeeStatus {
  label: string;
  amountDueMonthly: number;
  month: string;
  /** Human-readable one-liner, e.g. "✅ paid on 2026-10-01". */
  summary: string;
}

/**
 * Read-only payment status for one user: looks at this month's Payments record and HCB, but
 * never writes to Airtable, DMs anyone, or advances late/demotion steps (unlike
 * checkMonthlyPayments). Safe to call on demand from the Slack admin UI.
 * @param email - The user's email (case-insensitive).
 * @returns a one-item list, or an empty array if the user isn't billed yet (no paying org).
 */
export async function getPaymentStatusForEmail(
  email: string,
): Promise<PayeeStatus[]> {
  const wanted = email.trim().toLowerCase();
  const userRecords = await getRecords(CLAUDE_USERS_TABLE);
  const user = userRecords.find(
    (r) => String(r.fields["Email"] ?? "").toLowerCase() === wanted,
  );
  if (!user || !isBillableUser(user)) return [];

  const payee = parseUserPayee(user);
  const month = currentMonthLabel();
  const since = paymentLookbackStart();
  const [donations, transactions, usedPaymentIds] = await Promise.all([
    getHqDonations(since),
    getHqPaymentTransactions(since),
    fetchUsedPaymentIds(),
  ]);

  const payment = await findPaymentForMonth(payee, month);
  const base = {
    label: payee.label,
    amountDueMonthly: payee.amountDueMonthly,
    month,
  };

  if (payment?.paid) {
    return [
      {
        ...base,
        summary: `✅ paid${payment.paymentDate ? ` on ${payment.paymentDate}` : ""}`,
      },
    ];
  }

  const detected = await detectPayment(
    payee,
    month,
    donations,
    transactions,
    payment?.paymentCode,
    usedPaymentIds,
  );
  if (detected) {
    return [
      {
        ...base,
        summary: `🟡 payment found on HCB (${detected.id}, ${detected.date}) but not recorded yet — the next billing check will record it`,
      },
    ];
  }

  if (!payment)
    return [
      {
        ...base,
        summary: "⚪ no payment record for this month yet, and nothing on HCB",
      },
    ];
  if (payment.demoted)
    return [{ ...base, summary: "🚫 missing — access deactivated" }];
  if (payment.lateTwo)
    return [{ ...base, summary: "🔴 missing (second late notice sent)" }];
  if (payment.lateOne)
    return [{ ...base, summary: "🟠 missing (late notice sent)" }];
  return [{ ...base, summary: "⚪ missing, not yet flagged late" }];
}

export interface UserPaymentInfo {
  email: string;
  amountDueMonthly: number;
  /** The PAY- code of this month's record, to quote to the person. */
  displayCode: string;
  donationUrl: string;
  monthlyDonationUrl: string;
  transferUrl: string;
}

/** Loads one Claude User's payee, or throws a readable error if the record is missing. */
async function loadPayeeForUser(userId: string): Promise<Payee> {
  return parseUserPayee(await getRecord(CLAUDE_USERS_TABLE, userId));
}

/**
 * Everything needed to tell one person how to pay their current month — the same code and
 * links billing's own DMs use, so a payment made through them is detected automatically.
 * Read-only: never creates a Payments record (see ensureCurrentMonthPaymentRecord).
 * @throws if the user has no Payments record for this month yet, so there's no PAY- code to quote.
 */
export async function getUserPaymentInfo(
  userId: string,
): Promise<UserPaymentInfo> {
  const payee = await loadPayeeForUser(userId);
  const month = currentMonthLabel();
  const paymentCode = (await findPaymentForMonth(payee, month))?.paymentCode;
  if (!paymentCode)
    throw new Error(`${payee.label} has no ${month} PAY- code to quote yet.`);

  return {
    email: payee.label,
    amountDueMonthly: payee.amountDueMonthly,
    displayCode: `PAY-${paymentCode}`,
    donationUrl: await buildDonationUrl(payee, payee.label, month, paymentCode),
    monthlyDonationUrl: buildMonthlyDonationUrl(
      await getHqDonationLink(),
      payee.id,
      payee.label,
      payee.amountDueMonthly,
    ),
    transferUrl: buildDisbursementUrl(payee, month, paymentCode),
  };
}

/**
 * Makes sure a Claude User has a Payments record for the current month, creating it the same
 * way the scheduled billing check would (month, person, fresh PAY- code). If their payment is
 * already on HCB, the new record is stamped paid instead of left open. Never sends a DM.
 * With dryRun, only reports what it would do.
 * @returns the PAY- code of the (new or existing) record (undefined for a dry run that would create one),
 * and whether this month is already paid — in which case there is nothing to ask the person for.
 */
export async function ensureCurrentMonthPaymentRecord(
  userId: string,
  dryRun = false,
): Promise<{
  created: boolean;
  paid: boolean;
  paymentCode: string | undefined;
}> {
  const payee = await loadPayeeForUser(userId);

  const month = currentMonthLabel();
  const existing = await findPaymentForMonth(payee, month);
  if (existing)
    return {
      created: false,
      paid: existing.paid,
      paymentCode: existing.paymentCode,
    };
  if (dryRun) return { created: false, paid: false, paymentCode: undefined };

  const [donations, transactions, existingCodes, usedPaymentIds] =
    await Promise.all([
      getHqDonations(paymentLookbackStart()),
      getHqPaymentTransactions(paymentLookbackStart()),
      fetchExistingCodes(PAYMENTS_TABLE, PAYMENT_CODE_FIELD),
      fetchUsedPaymentIds(),
    ]);
  const detected = await detectPayment(
    payee,
    month,
    donations,
    transactions,
    undefined,
    usedPaymentIds,
  );

  const paymentCode = generatePaymentCode(existingCodes);
  const fields: Airtable.FieldSet = {
    Month: month,
    person: payee.claudeUserIds,
    [PAYMENT_CODE_FIELD]: paymentCode,
  };
  if (detected) {
    fields["date of payment"] = detected.date;
    fields["txn"] = detected.id;
  }
  await createRecords(PAYMENTS_TABLE, [fields]);
  console.log(
    `[billing] ${payee.label}: created ${month} payment record (${paymentCode})${detected ? `, already paid via ${detected.id}` : ""}`,
  );
  return { created: true, paid: Boolean(detected), paymentCode };
}

export interface AutopayTarget {
  email: string;
  slackId?: string;
  /** Already deactivated: auto-pay must leave them alone. */
  deactivated: boolean;
  month: string;
  /** This month is already paid, so nothing should be pulled. */
  paid: boolean;
  amountCents: number;
  /** The bare code (no "PAY-" prefix) that goes in the transfer memo so payment detection matches it. */
  paymentCode: string | undefined;
}

/**
 * What an auto-pay run needs to know about one person this month. Makes sure the month's
 * Payments record exists first (that is where the PAY- code comes from), without sending a DM.
 * With dryRun it never creates the record, so `paymentCode` may be undefined.
 */
export async function getAutopayTarget(
  userId: string,
  dryRun = false,
): Promise<AutopayTarget> {
  const { paid, paymentCode } = await ensureCurrentMonthPaymentRecord(
    userId,
    dryRun,
  );
  const record = await getRecord(CLAUDE_USERS_TABLE, userId);
  const payee = parseUserPayee(record);
  const amountCents = Math.round(payee.amountDueMonthly * 100);
  // A running monthly donation will cover this month, so pulling as well would charge twice.
  const prepaid = await findCoveringPlan(payee.id, currentMonthLabel());
  const coveredByDonation =
    !paid &&
    hasActiveMonthlyDonation(
      await getHqDonations(paymentLookbackStart()),
      payee.id,
      amountCents,
    );
  return {
    email: payee.label,
    slackId: payee.payingSlackId,
    deactivated: Boolean(record.fields["account deactivated"]),
    month: currentMonthLabel(),
    paid: paid || coveredByDonation || Boolean(prepaid),
    amountCents,
    paymentCode,
  };
}

/**
 * Deactivates someone whose auto-pay failed for the last time. DMs the admin about the failure
 * *first* (so they hear about it even if a later step throws), then runs the normal deactivation:
 * seat demotion, Payments/Users flags, admin "remove the seat" DM and a DM to the person.
 * @param reason - Human-readable summary of the failed attempts, included in the admin alert.
 */
export async function deactivateForFailedAutopay(
  userId: string,
  reason: string,
  dryRun = false,
  skipSlack = dryRun,
): Promise<void> {
  const payee = await loadPayeeForUser(userId);
  const month = currentMonthLabel();

  const alert = `🔁 Auto-pay from HCB failed for the third time for *${payee.label}* (${month}), so I'm deactivating them.\n${reason}`;
  if (skipSlack) console.log(`[billing] DRY RUN — would DM admin:\n${alert}`);
  else await sendSlackDm(ADMIN_SLACK_ID, alert);

  await ensureCurrentMonthPaymentRecord(userId, dryRun);
  const payment = await findPaymentForMonth(payee, month);
  if (!payment) {
    if (!dryRun)
      throw new Error(
        `No ${month} Payments record for ${payee.label} to deactivate against.`,
      );
    console.log(
      `[billing] DRY RUN — would deactivate ${payee.label} after failed auto-pay`,
    );
    return;
  }
  await deactivate(payee, payment, month, dryRun, skipSlack);
}

/**
 * Activates long-term plans whose payment has arrived. The plan starts this month, or next month
 * if this one is already paid.
 * @param dryRun - Log what would change instead of writing to Airtable.
 * @returns the codes of the plans just activated.
 */
export async function recordLongTermPayments(
  dryRun = false,
): Promise<string[]> {
  const store = new LongTermStore();
  const pending = (await store.listPlans()).filter((plan) => !plan.paidDate);
  if (pending.length === 0) return [];

  const since = paymentLookbackStart();
  const [donations, transactions] = await Promise.all([
    getHqDonations(since),
    getHqPaymentTransactions(since),
  ]);
  const payments = [
    ...donations
      .filter((donation) => !donation.refunded)
      .map((d) => ({
        id: d.id,
        date: d.date,
        amountCents: d.amount_cents,
        text: d.message,
      })),
    ...transactions
      .filter((tx) => tx.type === "transfer")
      .map((t) => ({
        id: t.id,
        date: t.date,
        amountCents: t.amount_cents,
        text: getTransferText(t),
      })),
  ];

  // One payment activates one plan, and a payment already counted elsewhere activates none.
  const usedPaymentIds = await fetchUsedPaymentIds();
  for (const plan of await store.listPlans())
    if (plan.txnId) usedPaymentIds.add(plan.txnId);

  const activated: string[] = [];
  for (const plan of pending) {
    const payment = findPlanPayment(plan, payments, usedPaymentIds);
    if (!payment) continue;
    usedPaymentIds.add(payment.id);
    const payee = await loadPayeeForUser(plan.userId);
    const now = new Date();
    const month = currentMonthLabel();
    const alreadyPaid = (await findPaymentForMonth(payee, month))?.paid;
    const startMonth = alreadyPaid
      ? new Date(now.getFullYear(), now.getMonth() + 1, 1).toLocaleString(
          "en-US",
          { month: "long", year: "numeric" },
        )
      : month;
    if (dryRun) {
      console.log(
        `[billing] DRY RUN — would start ${plan.code} for ${payee.label} from ${startMonth}`,
      );
      continue;
    }
    await store.markPaid(plan.id, {
      startMonth,
      paidDate: toDateOnly(payment.date),
      txnId: payment.id,
    });
    activated.push(plan.code);
    await sendSlackDm(
      ADMIN_SLACK_ID,
      `📅 ${payee.label} prepaid ${plan.months} months (${plan.code}), starting ${startMonth}.`,
    );
  }
  return activated;
}
