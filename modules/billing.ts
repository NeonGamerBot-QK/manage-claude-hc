import { getRecords, getRecord, createRecords, updateRecords } from "./airtable";
import { generatePaymentCode, fetchExistingCodes, isInviteCode } from "./paymentCodes";
import { demoteToNoClaude } from "./claude";
import { sendSlackDm } from "./slack";
import { ADMIN_SLACK_ID, SEAT_PRICE_USD, PREMIUM_SEAT_PRICE_USD, LATE_ONE_AFTER_DAYS, LATE_TWO_AFTER_DAYS, DEACTIVATE_AFTER_DAYS } from "./config";
import { getHqBalanceCents, getHqDonationLink, getHqDonations, getHqTransactions, isAnthropicCharge } from "./hcb";
import type { HcbDonation, HcbTransaction, PaymentSource } from "./hcb";
import type Airtable from "airtable";

const CLAUDE_USERS_TABLE = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
const ORGS_TABLE = process.env.AIRTABLE_ORGS_TABLE ?? "Claude Paying Orgs";
const PAYMENTS_TABLE = process.env.AIRTABLE_PAYMENTS_TABLE ?? "Payments";
const RECURRING_PAY_ID_FIELD = "recurring_pay_id";
const PAYMENT_CODE_FIELD = "payment-id-confirmation";
// Tags the donor "name" field for human legibility when scanning the HCB ledger — no
// longer load-bearing for matching (see messageMatchesPayee), which uses the PAY-/REC-
// codes embedded in the donation "message" field instead.
const DONATION_TAG = "[hq-claude-donation]";

// Orgs billing ignores entirely (no payment records, DMs, late notices or deactivation).
// HQ and Clubs used to be listed here as internal orgs, but they're billed like everyone else now.
const SKIPPED_PAYEE_IDS = new Set([
    "reckH1GVrF8KIVLAR", // Nobody (not using claude)
]);

// A "payee" is a Claude Paying Org — one or more Claude Users share the same monthly bill,
// and only the org's designated lead payee gets billing DMs, never the other members.
interface Payee {
    id: string;
    label: string;
    payingSlackId: string | undefined;
    claudeUserIds: string[];
    claudeUserEmails: string[];
    amountDueMonthly: number;
    paymentIds: string[];
    hcbOrgSource: string | undefined;
    recurringPayId: string | undefined;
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
}

// Premium is read only from the "premium" checkbox on the Claude Users table. The group's own
// "Amount Due Monthly" formula (Num Users × 8) is deliberately ignored: it can't see premium.
function toSeatUser(record: Airtable.Record<Airtable.FieldSet>): SeatUser {
    return {
        email: record.fields["Email"] as string,
        monthlyUsd: record.fields["premium"] ? PREMIUM_SEAT_PRICE_USD : SEAT_PRICE_USD,
    };
}

/** Sum of every member's own rate; a member missing from the lookup counts as a standard seat. */
function sumSeatPrices(userIds: string[], usersById: Map<string, SeatUser>): number {
    return userIds.reduce((total, id) => total + (usersById.get(id)?.monthlyUsd ?? SEAT_PRICE_USD), 0);
}

function parsePayee(record: Airtable.Record<Airtable.FieldSet>, usersById: Map<string, SeatUser>): Payee {
    const claudeUserIds = (record.fields["Claude Users"] as string[]) ?? [];
    return {
        id: record.id,
        label: cleanLabel((record.fields["Paid From"] as string | undefined) ?? record.id),
        payingSlackId: record.fields["paying slack ID"] as string | undefined,
        claudeUserIds,
        claudeUserEmails: claudeUserIds.map((id) => usersById.get(id)?.email ?? "unknown"),
        amountDueMonthly: sumSeatPrices(claudeUserIds, usersById),
        paymentIds: (record.fields["Payments"] as string[]) ?? [],
        hcbOrgSource: record.fields["HCB Org Source"] as string | undefined,
        recurringPayId: record.fields[RECURRING_PAY_ID_FIELD] as string | undefined,
    };
}

function describePayee(payee: Payee): string {
    return `$${payee.amountDueMonthly}/mo for ${payee.claudeUserEmails.join(", ")}`;
}

function parsePaymentRecord(record: Airtable.Record<Airtable.FieldSet>): PaymentRecord {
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
        createdAt: new Date((record as unknown as { _rawJson: { createdTime: string } })._rawJson.createdTime),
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
    return new Date(startOfMonth.getTime() - 2 * 24 * 60 * 60 * 1000);
}

// Falls back to the group's first Claude User when no lead payee is explicitly set,
// so a payee always resolves to exactly one recipient — never the whole group.
async function resolveSlackId(payee: Payee): Promise<string | undefined> {
    if (payee.payingSlackId) return payee.payingSlackId;

    const firstUserId = payee.claudeUserIds[0];
    if (!firstUserId) return undefined;

    const record = await getRecord(CLAUDE_USERS_TABLE, firstUserId);
    return record.fields["Slack ID"] as string | undefined;
}

// Embeds PAY-<code>/REC-<code> markers in the donation message so messageMatchesPayee can
// find this donation later — PAY identifies this specific month's Payments record,
// REC identifies the payee itself (recurring_pay_id), stable across months.
function paymentCodesList(payee: Payee, paymentCode: string | undefined): string {
    const codes = [paymentCode && `PAY-${paymentCode}`, payee.recurringPayId && `REC-${payee.recurringPayId}`].filter(Boolean);
    return codes.join(", ");
}

function paymentCodesLabel(payee: Payee, paymentCode: string | undefined): string {
    const codes = paymentCodesList(payee, paymentCode);
    return codes ? ` (${codes})` : "";
}

async function buildDonationUrl(payee: Payee, leadPayeeEmail: string, month: string, paymentCode: string | undefined): Promise<string> {
    const baseLink = await getHqDonationLink();
    const url = new URL(baseLink);
    const localPart = leadPayeeEmail.split("@")[0];

    url.searchParams.set("message", `Claude payment for ${payee.label} — ${month}${paymentCodesLabel(payee, paymentCode)}`);
    url.searchParams.set("goods", "true");
    url.searchParams.set("amount", String(Math.round(payee.amountDueMonthly * 100)));
    url.searchParams.set("email", leadPayeeEmail);
    url.searchParams.set("name", `${localPart} ${DONATION_TAG}`);
    return url.toString();
}

function buildDisbursementUrl(payee: Payee, month: string, paymentCode: string | undefined): string {
    const amountCents = Math.round(payee.amountDueMonthly * 100);
    const url = new URL("https://hcb.hackclub.com/disbursements/new");
    // Without a known source org the payer just picks one on HCB's form.
    if (payee.hcbOrgSource) url.searchParams.set("source_event_id", payee.hcbOrgSource);
    url.searchParams.set("amount", String(amountCents));
    // The message is just the same PAY-/REC- codes the donation link embeds (nothing else, to keep
    // it short) — findTransferMatch requires this code to actually count a transfer as payment.
    url.searchParams.set("message", paymentCodesList(payee, paymentCode));
    return url.toString();
}

async function notify(
    payee: Payee,
    month: string,
    headline: string,
    paymentCode: string | undefined,
    skipSlack = false
): Promise<void> {
    if (!payee.payingSlackId) {
        console.warn(`[billing] ${payee.label}: no lead payee Slack ID on file, skipping DM`);
        return;
    }
    const leadPayeeEmail = payee.claudeUserEmails[0] ?? "unknown@hackclub.com";
    const donationLink = await buildDonationUrl(payee, leadPayeeEmail, month, paymentCode);
    const disbursementLink = buildDisbursementUrl(payee, month, paymentCode);
    const disbursementLine = `\n*Already have your own HCB org?* <${disbursementLink}|Transfer here instead>`;
    const message = `${headline}\n\n*Amount owed:* ${describePayee(payee)}\n<${donationLink}|Donate here>${disbursementLine}`;

    if (skipSlack) {
        console.log(`[billing] DRY RUN — would DM ${payee.payingSlackId} (${payee.label}):\n${message}`);
        return;
    }
    await sendSlackDm(payee.payingSlackId, message);
}

async function findPaymentForMonth(payee: Payee, month: string): Promise<PaymentRecord | undefined> {
    const records = await Promise.all(payee.paymentIds.map((id) => getRecord(PAYMENTS_TABLE, id)));
    // Invite-seat payments also carry a Month but aren't the group's monthly bill.
    const match = records.find((r) => r.fields["Month"] === month && !isInviteCode(r.fields[PAYMENT_CODE_FIELD]));
    return match ? parsePaymentRecord(match) : undefined;
}

function isSameMonth(dateStr: string, month: string): boolean {
    const d = new Date(dateStr);
    return `${d.toLocaleString("en-US", { month: "long" })} ${d.getFullYear()}` === month;
}

// Donors can type anything into HCB's freeform donor "name" field, so matching on it was
// a fuzzy substring guess. Instead we embed structured PAY-<code>/REC-<code> markers into
// the donation "message" field ourselves (see buildDonationUrl) and match on those: PAY is
// this month's specific Payments record code (only exists once that record's been created —
// see createPaymentRecord), REC is the payee's own stable recurring_pay_id (always available).
function messageMatchesPayee(message: string, payee: Payee, paymentCode: string | undefined): boolean {
    if (paymentCode && message.includes(`PAY-${paymentCode}`)) return true;
    if (payee.recurringPayId && message.includes(`REC-${payee.recurringPayId}`)) return true;
    return false;
}

// Matches a donation made via the hq-claude-clearinghouse donation page: the amount must
// match exactly, in the right month, with the payee's own PAY-/REC- code embedded in the
// donation message — no leniency, a donation that doesn't carry the code never counts.
function findDonationMatch(
    payee: Payee,
    month: string,
    donations: HcbDonation[],
    paymentCode: string | undefined
): HcbDonation | undefined {
    const expectedCents = Math.round(payee.amountDueMonthly * 100);
    return donations.find(
        (d) => d.amount_cents === expectedCents && isSameMonth(d.date, month) && messageMatchesPayee(d.message, payee, paymentCode)
    );
}

// Matches an incoming disbursement transfer (the source org may or may not be known —
// see buildDisbursementUrl): same rule as donations — amount + month + the payee's own
// PAY-/REC- code embedded in the transfer memo is required, not just an amount coincidence.
function findTransferMatch(
    payee: Payee,
    month: string,
    transactions: HcbTransaction[],
    paymentCode: string | undefined
): HcbTransaction | undefined {
    const expectedCents = Math.round(payee.amountDueMonthly * 100);
    return transactions.find(
        (t) =>
            t.type === "transfer" &&
            t.amount_cents === expectedCents &&
            isSameMonth(t.date, month) &&
            messageMatchesPayee(`${t.memo} ${t.reason ?? ""}`, payee, paymentCode)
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
    paymentCode: string | undefined
): Promise<DetectedPayment | undefined> {
    const transfer = findTransferMatch(payee, month, transactions, paymentCode);
    if (transfer) return { id: transfer.id, date: toDateOnly(transfer.date) };

    const donation = findDonationMatch(payee, month, donations, paymentCode);
    if (donation) return { id: donation.id, date: toDateOnly(donation.date), donationMessage: donation.message };

    return undefined;
}

/** Pulls the digits out of a "PAY-1234" / "REC-1234" style marker in a donation message. */
function extractCode(prefix: "PAY" | "REC", message: string): string | undefined {
    return message.match(new RegExp(`${prefix}-(\\w+)`))?.[1];
}

// A donation's PAY-code might name a Payments row that already exists in Airtable but was
// never linked to this payee/month — e.g. a placeholder row someone pre-created with just
// a code. We adopt that row (link payee + set month) instead of creating a duplicate, but
// only if it's still unassigned (no Month set) — a row that's already tied to a month is
// someone else's completed record, and a stray code match there should never overwrite it.
async function findAdoptablePaymentRecord(donationMessage: string): Promise<Airtable.Record<Airtable.FieldSet> | undefined> {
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
    skipSlack: boolean
): Promise<void> {
    const paymentCode = record.fields[PAYMENT_CODE_FIELD] as string;
    const existingPayeeIds = (record.fields["payee"] as string[]) ?? [];
    const existingPersonIds = (record.fields["person"] as string[]) ?? [];
    const fields: Airtable.FieldSet = {
        Month: month,
        payee: [...new Set([...existingPayeeIds, payee.id])],
        person: [...new Set([...existingPersonIds, ...payee.claudeUserIds])],
        "date of payment": detected.date,
        txn: detected.id,
    };

    if (dryRun) {
        console.log(
            `[billing] DRY RUN — would attach existing payment record ${record.id} (${paymentCode}) to ${payee.label} for ${month}`
        );
    } else {
        await updateRecords(PAYMENTS_TABLE, [{ id: record.id, fields }]);
        console.log(`[billing] ${payee.label}: attached existing payment record ${record.id} (${paymentCode}) for ${month}`);
    }

    await notify(payee, month, `Thanks! We found your Claude payment for *${month}* and marked it paid.`, paymentCode, skipSlack);
}

async function createPaymentRecord(
    payee: Payee,
    month: string,
    detected: { id: string; date: string } | undefined,
    existingPaymentCodes: Set<string>,
    dryRun = false,
    skipSlack = dryRun
): Promise<void> {
    const paymentCode = generatePaymentCode(existingPaymentCodes);
    const fields: Airtable.FieldSet = {
        Month: month,
        payee: [payee.id],
        person: payee.claudeUserIds,
        [PAYMENT_CODE_FIELD]: paymentCode,
    };
    if (detected) {
        fields["date of payment"] = detected.date;
        fields["txn"] = detected.id;
    }

    if (dryRun) {
        console.log(`[billing] DRY RUN — would create ${month} payment record for ${payee.label} (${paymentCode})`);
    } else {
        await createRecords(PAYMENTS_TABLE, [fields]);
    }

    if (detected) {
        console.log(
            `[billing] ${payee.label}: ${dryRun ? "would create" : "created"} ${month} payment record, already paid via ${detected.id}`
        );
        await notify(payee, month, `Thanks! We found your Claude payment for *${month}* and marked it paid.`, paymentCode, skipSlack);
        return;
    }

    console.log(`[billing] ${payee.label}: ${dryRun ? "would create" : "created"} ${month} payment record`);
    await notify(
        payee,
        month,
        `Hey! We just started tracking your Claude payment for *${month}* — no payment is on file yet, so make sure you're paid up to keep Claude access for your group.`,
        paymentCode,
        skipSlack
    );
}

// Marks the next late step (Late One, then Late two) and returns the resulting state.
async function escalateLate(
    payee: Payee,
    payment: PaymentRecord,
    month: string,
    dryRun = false,
    skipSlack = dryRun
): Promise<PaymentRecord> {
    if (!payment.lateOne) {
        if (dryRun) {
            console.log(`[billing] DRY RUN — would mark Late One for ${payee.label} (${month})`);
        } else {
            await updateRecords(PAYMENTS_TABLE, [{ id: payment.id, fields: { "Late One ": true } }]);
            console.log(`[billing] ${payee.label}: marked Late One for ${month}`);
        }
        await notify(
            payee,
            month,
            `First late notice: we still don't have a payment on file for Claude for *${month}*. Please pay soon to avoid losing access.`,
            payment.paymentCode,
            skipSlack
        );
        return { ...payment, lateOne: true };
    }

    if (!payment.lateTwo) {
        if (dryRun) {
            console.log(`[billing] DRY RUN — would mark Late two for ${payee.label} (${month})`);
        } else {
            await updateRecords(PAYMENTS_TABLE, [{ id: payment.id, fields: { "Late two": true } }]);
            console.log(`[billing] ${payee.label}: marked Late two for ${month}`);
        }
        await notify(
            payee,
            month,
            `Second late notice: your Claude payment for *${month}* is still missing. One more missed check-in and Claude access for your group will be deactivated.`,
            payment.paymentCode,
            skipSlack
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
async function notifyAdminDeactivated(payee: Payee, month: string, demoted: boolean[], skipSlack: boolean): Promise<void> {
    const removed = payee.claudeUserEmails.filter((_, i) => demoted[i]);
    const toRemove = payee.claudeUserEmails.filter((_, i) => !demoted[i]);

    const lines = [`🚫 *${payee.label}* was deactivated for a missing *${month}* payment.`];
    if (toRemove.length > 0) lines.push(`*Remove their Claude seat(s) manually:*\n${toRemove.map((e) => `• ${e}`).join("\n")}`);
    if (removed.length > 0) lines.push(`_Seat(s) already removed automatically:_\n${removed.map((e) => `• ${e}`).join("\n")}`);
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
    skipSlack = dryRun
): Promise<void> {
    if (dryRun) {
        console.log(`[billing] DRY RUN — would deactivate Claude access for ${payee.label} (missing ${month} payment)`);
    } else {
        const demoted = await Promise.all(payee.claudeUserIds.map((id) => demoteToNoClaude(id)));
        await updateRecords(PAYMENTS_TABLE, [{ id: payment.id, fields: { Demoted: true } }]);
        await updateRecords(
            CLAUDE_USERS_TABLE,
            payee.claudeUserIds.map((id) => ({ id, fields: { "account deactivated": true } }))
        );
        // After the writes: if one throws, the next run retries the whole deactivation, and
        // we don't want the admin DMed twice for it.
        await notifyAdminDeactivated(payee, month, demoted, skipSlack);
        console.log(`[billing] ${payee.label}: deactivated Claude access for missing ${month} payment`);
    }
    await notify(
        payee,
        month,
        `Claude access for your group has been deactivated due to a missing payment for *${month}*. Contact neon to restore access once you're paid up.`,
        payment.paymentCode,
        skipSlack
    );
}

async function processPayee(
    rawPayee: Payee,
    month: string,
    donations: HcbDonation[],
    transactions: HcbTransaction[],
    existingPaymentCodes: Set<string>,
    dryRun = false,
    skipSlack = dryRun
): Promise<PayeeOutcome | undefined> {
    if (rawPayee.claudeUserIds.length === 0) return undefined;

    const payee: Payee = { ...rawPayee, payingSlackId: await resolveSlackId(rawPayee) };

    let payment = await findPaymentForMonth(payee, month);

    if (!payment) {
        // No Payments record linked to this payee for this month yet, so there's no
        // PAY-code to match against — only the payee's own stable REC-code can identify a
        // donation made ahead of time.
        const detected = await detectPayment(payee, month, donations, transactions, undefined);

        const adoptable = detected?.donationMessage ? await findAdoptablePaymentRecord(detected.donationMessage) : undefined;
        if (adoptable) {
            await adoptExistingPaymentRecord(adoptable, payee, month, detected!, dryRun, skipSlack);
        } else {
            await createPaymentRecord(payee, month, detected, existingPaymentCodes, dryRun, skipSlack);
        }
        return { payee, updated: true, paid: Boolean(detected) };
    }

    let recordUpdated = false;

    if (!payment.paid) {
        const detected = await detectPayment(payee, month, donations, transactions, payment.paymentCode);
        if (detected) {
            if (dryRun) {
                console.log(`[billing] DRY RUN — would mark payment ${detected.id} detected for ${payee.label} (${month})`);
            } else {
                await updateRecords(PAYMENTS_TABLE, [
                    { id: payment.id, fields: { "date of payment": detected.date, txn: detected.id } },
                ]);
                console.log(`[billing] ${payee.label}: detected payment ${detected.id} for ${month}`);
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

    // One escalation step per run at most, and only once the record is old enough for that step.
    // Gating on the record's age (not just on which flags are set) is what guarantees "Late One"
    // can never land an hour after a record was created, whatever triggers the run.
    const ageDays = (Date.now() - payment.createdAt.getTime()) / 86_400_000;
    const bothLateSent = payment.lateOne && payment.lateTwo;
    const requiredAgeDays = !payment.lateOne ? LATE_ONE_AFTER_DAYS : !payment.lateTwo ? LATE_TWO_AFTER_DAYS : DEACTIVATE_AFTER_DAYS;

    if (ageDays < requiredAgeDays) {
        console.log(
            `[billing] ${payee.label}: unpaid for ${month}, next step not due yet (record is ${ageDays.toFixed(1)}d old, needs ${requiredAgeDays}d)`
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
export async function recordHcbSourceOrg(orgId: string, orgLabel: string, source: PaymentSource | undefined): Promise<void> {
    if (!source) return;

    if (source.kind === "donation") {
        console.log(`Linked transaction is a personal donation from "${source.name}" — not an HCB org, leaving "HCB Source Org" as-is.`);
        return;
    }

    const orgRecord = await getRecord(ORGS_TABLE, orgId);
    if (orgRecord.fields["HCB Source Org"]) {
        console.log(`"${orgLabel}" already has an "HCB Source Org" on file — leaving it as "${orgRecord.fields["HCB Source Org"]}".`);
        return;
    }

    await updateRecords(ORGS_TABLE, [{ id: orgId, fields: { "HCB Source Org": source.name } }]);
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
 * Slack app's Home tab so a user can see their own group's pay status without anyone
 * having to look it up in Airtable. Returns undefined if this Slack ID isn't linked to
 * a Claude User record, or that user isn't tied to any paying org. A person can be
 * linked to more than one paying org (e.g. as a member of several groups), so this
 * returns one entry per linked org rather than assuming just the first.
 */
export async function getPaymentHistoryForSlackUser(slackId: string): Promise<PaymentHistory[] | undefined> {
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
        console.warn(`[billing] Slack ID ${slackId} matches ${userRecords.length} Claude User records (${emails}) — Airtable data needs fixing.`);
    }
    const userRecord = userRecords[0];
    if (!userRecord) return undefined;

    const orgIds = (userRecord.fields["Claude Paying Orgs"] as string[]) ?? [];
    if (orgIds.length === 0) return undefined;

    // Load every user (not just this one) so the group's total counts each member's own rate.
    const allUsers = await getRecords(CLAUDE_USERS_TABLE, { fields: ["Email", "premium"] });
    const usersById = new Map(allUsers.map((r) => [r.id, toSeatUser(r)]));

    return Promise.all(
        orgIds.map(async (orgId) => {
            const orgRecord = await getRecord(ORGS_TABLE, orgId);
            const payee = parsePayee(orgRecord, usersById);

            const paymentRecords = await Promise.all(payee.paymentIds.map((id) => getRecord(PAYMENTS_TABLE, id)));
            // Invite-seat payments (see invites.ts) aren't monthly bills.
            const entries = paymentRecords
                .filter((record) => record.fields["Month"] && !isInviteCode(record.fields[PAYMENT_CODE_FIELD]))
                .map(parsePaymentRecord)
                .sort((a, b) => monthSortKey(b.month) - monthSortKey(a.month));

            return { payeeLabel: payee.label, amountDueMonthly: payee.amountDueMonthly, entries };
        })
    );
}

export async function checkMonthlyPayments(
    onlyEmail?: string,
    dryRun = false,
    skipSlack = dryRun
): Promise<MonthlyPaymentsSummary | undefined> {
    // The caller decides *when* billing runs (see index.ts / billingSchedule.ts); this just does
    // the work. Scoping to a single email is index.ts's TEST_MODE plumbed through as TEST_EMAIL.
    // Payment matching (see findDonationMatch/findTransferMatch) always requires the exact amount
    // plus the payee's own PAY-/REC- code, scoped or not.
    const modeLabel = dryRun ? " (DRY RUN)" : skipSlack ? " (Slack DMs suppressed)" : "";
    console.log(`[billing] Running monthly payment check${modeLabel}`);
    const userRecords = await getRecords(CLAUDE_USERS_TABLE);
    const usersById = new Map(userRecords.map((r) => [r.id, toSeatUser(r)]));

    const orgRecords = await getRecords(ORGS_TABLE);
    let payees = orgRecords
        .map((r) => parsePayee(r, usersById))
        .filter((p) => !SKIPPED_PAYEE_IDS.has(p.id));

    if (onlyEmail) {
        const matchingUser = userRecords.find((r) => r.fields["Email"] === onlyEmail);
        const orgIds = new Set((matchingUser?.fields["Claude Paying Orgs"] as string[]) ?? []);
        payees = payees.filter((p) => orgIds.has(p.id));
        console.log(`[billing] TEST MODE — restricting to ${onlyEmail}'s payee (${payees.length} match)`);
    }

    const month = currentMonthLabel();
    const since = paymentLookbackStart();
    const [donations, transactions, existingPaymentCodes] = await Promise.all([
        getHqDonations(since),
        getHqTransactions(since),
        fetchExistingCodes(PAYMENTS_TABLE, PAYMENT_CODE_FIELD),
    ]);
    const outcomes = (
        await Promise.all(
            payees.map((p) =>
                processPayee(p, month, donations, transactions, existingPaymentCodes, dryRun, skipSlack)
            )
        )
    ).filter((o): o is PayeeOutcome => o !== undefined);
    console.log(`[billing] Done — processed ${payees.length} payees for ${month}`);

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
export async function recordDetectedPayments(dryRun = false): Promise<string[]> {
    const userRecords = await getRecords(CLAUDE_USERS_TABLE);
    const usersById = new Map(userRecords.map((r) => [r.id, toSeatUser(r)]));
    const orgRecords = await getRecords(ORGS_TABLE);
    const payees = orgRecords
        .map((r) => parsePayee(r, usersById))
        .filter((p) => !SKIPPED_PAYEE_IDS.has(p.id) && p.claudeUserIds.length > 0);

    const month = currentMonthLabel();

    // Only payees with an unpaid, not-yet-demoted record need an HCB lookup; skip the fetch otherwise.
    const unpaid: { payee: Payee; payment: PaymentRecord }[] = [];
    for (const payee of payees) {
        const payment = await findPaymentForMonth(payee, month);
        if (payment && !payment.paid && !payment.demoted) unpaid.push({ payee, payment });
    }
    if (unpaid.length === 0) return [];

    const since = paymentLookbackStart();
    const [donations, transactions] = await Promise.all([getHqDonations(since), getHqTransactions(since)]);

    const recorded: string[] = [];
    for (const { payee, payment } of unpaid) {
        try {
            const detected = await detectPayment(payee, month, donations, transactions, payment.paymentCode);
            if (!detected) continue;

            if (dryRun) {
                console.log(`[billing] DRY RUN — would mark payment ${detected.id} detected for ${payee.label} (${month})`);
            } else {
                await updateRecords(PAYMENTS_TABLE, [
                    { id: payment.id, fields: { "date of payment": detected.date, txn: detected.id } },
                ]);
                console.log(`[billing] ${payee.label}: detected payment ${detected.id} for ${month}`);
            }
            recorded.push(payee.label);
        } catch (err) {
            console.error(`[billing] failed to check payment for ${payee.label}:`, err);
        }
    }
    return recorded;
}

export interface ClaudeStats {
    month: string;
    /** People with a Claude seat in a billed group, and how many of them are covered by a paid group. */
    seatsTotal: number;
    seatsPaid: number;
    premiumSeats: number;
    standardSeats: number;
    groupsTotal: number;
    groupsPaid: number;
    /** What every seat costs this month vs what has been paid so far (USD). */
    expectedUsd: number;
    collectedUsd: number;
    /** Unpaid groups by how far billing has escalated. */
    unpaidNotFlagged: number;
    unpaidLateOne: number;
    unpaidLateTwo: number;
    deactivated: number;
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
 * per-group details leave this function). Read-only: never writes to Airtable or DMs anyone.
 * Cached briefly because it's served to every viewer who opens the stats page.
 */
export async function getClaudeStats(): Promise<ClaudeStats> {
    if (cachedStats && cachedStats.expiresAt > Date.now()) return cachedStats.stats;

    const month = currentMonthLabel();
    const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);

    const [userRecords, orgRecords, paymentRecords, hcbBalanceUsd, anthropicChargedUsd] = await Promise.all([
        getRecords(CLAUDE_USERS_TABLE),
        getRecords(ORGS_TABLE),
        getRecords(PAYMENTS_TABLE, { filterByFormula: `{Month} = "${month}"` }),
        getHqBalanceCents().then((cents) => cents / 100, () => undefined),
        getHqTransactions(monthStart).then(
            (txs) => txs.filter(isAnthropicCharge).reduce((total, tx) => total - tx.amount_cents, 0) / 100,
            () => undefined
        ),
    ]);

    const usersById = new Map(userRecords.map((r) => [r.id, toSeatUser(r)]));
    const payees = orgRecords
        .map((r) => parsePayee(r, usersById))
        .filter((p) => !SKIPPED_PAYEE_IDS.has(p.id) && p.claudeUserIds.length > 0);

    // This month's group bill per payee. Invite-seat rows share the month but aren't monthly bills.
    const monthlyByPayee = new Map<string, PaymentRecord>();
    let pendingInvites = 0;
    for (const record of paymentRecords) {
        if (isInviteCode(record.fields[PAYMENT_CODE_FIELD])) {
            if (!record.fields["date of payment"]) pendingInvites++;
            continue;
        }
        const payeeId = ((record.fields["payee"] as string[] | undefined) ?? [])[0];
        if (payeeId) monthlyByPayee.set(payeeId, parsePaymentRecord(record));
    }

    const stats: ClaudeStats = {
        month,
        seatsTotal: 0,
        seatsPaid: 0,
        premiumSeats: 0,
        standardSeats: 0,
        groupsTotal: payees.length,
        groupsPaid: 0,
        expectedUsd: 0,
        collectedUsd: 0,
        unpaidNotFlagged: 0,
        unpaidLateOne: 0,
        unpaidLateTwo: 0,
        deactivated: 0,
        pendingInvites,
        hcbBalanceUsd,
        anthropicChargedUsd,
        generatedAt: new Date(),
    };

    for (const payee of payees) {
        const seatCount = payee.claudeUserIds.length;
        const premiumCount = payee.claudeUserIds.filter((id) => (usersById.get(id)?.monthlyUsd ?? SEAT_PRICE_USD) === PREMIUM_SEAT_PRICE_USD).length;
        stats.seatsTotal += seatCount;
        stats.premiumSeats += premiumCount;
        stats.standardSeats += seatCount - premiumCount;
        stats.expectedUsd += payee.amountDueMonthly;

        const payment = monthlyByPayee.get(payee.id);
        if (payment?.paid) {
            stats.groupsPaid++;
            stats.seatsPaid += seatCount;
            stats.collectedUsd += payee.amountDueMonthly;
        } else if (payment?.demoted) stats.deactivated++;
        else if (payment?.lateTwo) stats.unpaidLateTwo++;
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
 * Read-only payment status for every group a user belongs to: looks at this month's Payments
 * record and HCB, but never writes to Airtable, DMs anyone, or advances late/demotion steps
 * (unlike checkMonthlyPayments). Safe to call on demand from the Slack admin UI.
 * @param email - The user's email (case-insensitive).
 * @returns one status per group, or an empty array if the user isn't in any group yet.
 */
export async function getPaymentStatusForEmail(email: string): Promise<PayeeStatus[]> {
    const wanted = email.trim().toLowerCase();
    const userRecords = await getRecords(CLAUDE_USERS_TABLE);
    const user = userRecords.find((r) => String(r.fields["Email"] ?? "").toLowerCase() === wanted);
    const orgIds = new Set((user?.fields["Claude Paying Orgs"] as string[] | undefined) ?? []);
    if (orgIds.size === 0) return [];

    const usersById = new Map(userRecords.map((r) => [r.id, toSeatUser(r)]));
    const orgRecords = await getRecords(ORGS_TABLE);
    const payees = orgRecords
        .filter((r) => orgIds.has(r.id))
        .map((r) => parsePayee(r, usersById))
        .filter((p) => !SKIPPED_PAYEE_IDS.has(p.id));

    const month = currentMonthLabel();
    const since = paymentLookbackStart();
    const [donations, transactions] = await Promise.all([getHqDonations(since), getHqTransactions(since)]);

    return Promise.all(
        payees.map(async (payee): Promise<PayeeStatus> => {
            const payment = await findPaymentForMonth(payee, month);
            const base = { label: payee.label, amountDueMonthly: payee.amountDueMonthly, month };

            if (payment?.paid) {
                return { ...base, summary: `✅ paid${payment.paymentDate ? ` on ${payment.paymentDate}` : ""}` };
            }

            const detected = await detectPayment(payee, month, donations, transactions, payment?.paymentCode);
            if (detected) {
                return { ...base, summary: `🟡 payment found on HCB (${detected.id}, ${detected.date}) but not recorded yet — the next billing check will record it` };
            }

            if (!payment) return { ...base, summary: "⚪ no payment record for this month yet, and nothing on HCB" };
            if (payment.demoted) return { ...base, summary: "🚫 missing — access deactivated" };
            if (payment.lateTwo) return { ...base, summary: "🔴 missing (second late notice sent)" };
            if (payment.lateOne) return { ...base, summary: "🟠 missing (late notice sent)" };
            return { ...base, summary: "⚪ missing, not yet flagged late" };
        })
    );
}

export interface GroupPaymentInfo {
    label: string;
    amountDueMonthly: number;
    /** The code to quote to people: this month's PAY- code if a record exists, else the group's stable REC- code. */
    displayCode: string;
    donationUrl: string;
    transferUrl: string;
    /** Who billing DMs for this group (the "paying slack ID", else the first member). */
    leadSlackId: string | undefined;
}

/**
 * Everything needed to tell someone how to pay a group's current month — the same codes and
 * links billing's own DMs use, so a payment made through them is detected automatically.
 * Read-only: never creates a Payments record.
 * @throws if the group has neither a current PAY- code nor a recurring REC- code to quote.
 */
export async function getGroupPaymentInfo(orgId: string): Promise<GroupPaymentInfo> {
    const userRecords = await getRecords(CLAUDE_USERS_TABLE, { fields: ["Email", "premium"] });
    const usersById = new Map(userRecords.map((r) => [r.id, toSeatUser(r)]));
    const payee = parsePayee(await getRecord(ORGS_TABLE, orgId), usersById);

    const month = currentMonthLabel();
    const paymentCode = (await findPaymentForMonth(payee, month))?.paymentCode;
    const displayCode = paymentCode ? `PAY-${paymentCode}` : payee.recurringPayId ? `REC-${payee.recurringPayId}` : undefined;
    if (!displayCode) throw new Error(`${payee.label} has no PAY- or REC- payment code to quote.`);

    const leadEmail = payee.claudeUserEmails[0] ?? "unknown@hackclub.com";
    return {
        label: payee.label,
        amountDueMonthly: payee.amountDueMonthly,
        displayCode,
        donationUrl: await buildDonationUrl(payee, leadEmail, month, paymentCode),
        transferUrl: buildDisbursementUrl(payee, month, paymentCode),
        leadSlackId: await resolveSlackId(payee),
    };
}

/**
 * Makes sure a group has a Payments record for the current month, creating it the same way the
 * scheduled billing check would (month, group, members, fresh PAY- code). If the group's payment
 * is already on HCB, the new record is stamped paid instead of left open. Never sends a DM.
 * With dryRun, only reports what it would do.
 * @returns the PAY- code of the (new or existing) record, or undefined for a dry run that would create one.
 */
export async function ensureCurrentMonthPaymentRecord(
    orgId: string,
    dryRun = false
): Promise<{ created: boolean; paymentCode: string | undefined }> {
    const userRecords = await getRecords(CLAUDE_USERS_TABLE, { fields: ["Email", "premium"] });
    const usersById = new Map(userRecords.map((r) => [r.id, toSeatUser(r)]));
    const payee = parsePayee(await getRecord(ORGS_TABLE, orgId), usersById);

    const month = currentMonthLabel();
    const existing = await findPaymentForMonth(payee, month);
    if (existing) return { created: false, paymentCode: existing.paymentCode };
    if (dryRun) return { created: false, paymentCode: undefined };

    const [donations, transactions, existingCodes] = await Promise.all([
        getHqDonations(paymentLookbackStart()),
        getHqTransactions(paymentLookbackStart()),
        fetchExistingCodes(PAYMENTS_TABLE, PAYMENT_CODE_FIELD),
    ]);
    const detected = await detectPayment(payee, month, donations, transactions, undefined);

    const paymentCode = generatePaymentCode(existingCodes);
    const fields: Airtable.FieldSet = {
        Month: month,
        payee: [payee.id],
        person: payee.claudeUserIds,
        [PAYMENT_CODE_FIELD]: paymentCode,
    };
    if (detected) {
        fields["date of payment"] = detected.date;
        fields["txn"] = detected.id;
    }
    await createRecords(PAYMENTS_TABLE, [fields]);
    console.log(`[billing] ${payee.label}: created ${month} payment record (${paymentCode})${detected ? `, already paid via ${detected.id}` : ""}`);
    return { created: true, paymentCode };
}
