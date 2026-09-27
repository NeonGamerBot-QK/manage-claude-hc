import { getRecords, getRecord, createRecords, updateRecords } from "./airtable";
import { generatePaymentCode, fetchExistingCodes } from "./paymentCodes";
import { demoteToNoClaude } from "./claude";
import { sendSlackDm } from "./slack";
import { getHqDonationLink, getHqDonations, getHqTransactions, getOrgName } from "./hcb";
import type { HcbDonation, HcbTransaction, PaymentSource } from "./hcb";
import type Airtable from "airtable";

const BILLING_DAY = parseInt(process.env.BILLING_DAY ?? "1", 10);
const CLAUDE_USERS_TABLE = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
const ORGS_TABLE = process.env.AIRTABLE_ORGS_TABLE ?? "Claude Paying Orgs";
const PAYMENTS_TABLE = process.env.AIRTABLE_PAYMENTS_TABLE ?? "Payments";
const RECURRING_PAY_ID_FIELD = "recurring_pay_id";
const PAYMENT_CODE_FIELD = "payment-id-confirmation";
// Tags the donor "name" field for human legibility when scanning the HCB ledger — no
// longer load-bearing for matching (see messageMatchesPayee), which uses the PAY-/REC-
// codes embedded in the donation "message" field instead.
const DONATION_TAG = "[hq-claude-donation]";

// "HQ" and "Clubs" are internal Hack Club orgs, not real payees — they never owe a bill,
// so billing checks skip them entirely rather than DMing/escalating/deactivating for them.
const SKIPPED_PAYEE_IDS = new Set([
    "rec6ZMl3UbXxdFRRM", // HQ
    "recUdRxJv3FImUgg0", // Clubs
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
    lateOne: boolean;
    lateTwo: boolean;
    demoted: boolean;
    paymentCode: string | undefined;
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

function parsePayee(record: Airtable.Record<Airtable.FieldSet>, emailById: Map<string, string>): Payee {
    const claudeUserIds = (record.fields["Claude Users"] as string[]) ?? [];
    return {
        id: record.id,
        label: (record.fields["Paid From"] as string) ?? record.id,
        payingSlackId: record.fields["paying slack ID"] as string | undefined,
        claudeUserIds,
        claudeUserEmails: claudeUserIds.map((id) => emailById.get(id) ?? "unknown"),
        amountDueMonthly: (record.fields["Amount Due Monthly"] as number) ?? 0,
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
        lateOne: Boolean(record.fields["Late One "]),
        lateTwo: Boolean(record.fields["Late two"]),
        demoted: Boolean(record.fields["Demoted"]),
        paymentCode: record.fields[PAYMENT_CODE_FIELD] as string | undefined,
    };
}

function currentMonthLabel(): string {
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
function paymentCodesLabel(payee: Payee, paymentCode: string | undefined): string {
    const codes = [paymentCode && `PAY-${paymentCode}`, payee.recurringPayId && `REC-${payee.recurringPayId}`].filter(Boolean);
    return codes.length > 0 ? ` (${codes.join(", ")})` : "";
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

function buildDisbursementUrl(payee: Payee, month: string): string | undefined {
    if (!payee.hcbOrgSource) return undefined;

    const amountCents = Math.round(payee.amountDueMonthly * 100);
    const url = new URL("https://hcb.hackclub.com/disbursements/new");
    url.searchParams.set("source_event_id", payee.hcbOrgSource);
    url.searchParams.set("event_id", "hq-claude-clearinghouse");
    url.searchParams.set("amount", String(amountCents));
    url.searchParams.set("message", `Claude payment for ${payee.label} — ${month}`);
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
    const disbursementLink = buildDisbursementUrl(payee, month);
    const disbursementLine = disbursementLink
        ? `\n*Already have your own HCB org?* <${disbursementLink}|Transfer here instead>`
        : "";
    const message = `${headline}\n\n*Amount owed:* ${describePayee(payee)}\n<${donationLink}|Donate here>${disbursementLine}`;

    if (skipSlack) {
        console.log(`[billing] DRY RUN — would DM ${payee.payingSlackId} (${payee.label}):\n${message}`);
        return;
    }
    await sendSlackDm(payee.payingSlackId, message);
}

async function findPaymentForMonth(payee: Payee, month: string): Promise<PaymentRecord | undefined> {
    const records = await Promise.all(payee.paymentIds.map((id) => getRecord(PAYMENTS_TABLE, id)));
    const match = records.find((r) => r.fields["Month"] === month);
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

// In test mode (index.ts's TEST_MODE, threaded down as `testMode` here), a real $1 donation
// is accepted as "the" payment regardless of what's actually owed — lets us validate the
// whole matching pipeline against production HCB data without donating the full monthly
// amount. Only takes effect when checkMonthlyPayments is scoped to a single test payee.
const TEST_MODE_DONATION_CENTS = 100;

// Matches a donation made via the hq-claude-clearinghouse donation page by its embedded
// PAY-/REC- code, with amount + month kept as a sanity check against a stray code collision.
function findDonationMatch(
    payee: Payee,
    month: string,
    donations: HcbDonation[],
    paymentCode: string | undefined,
    testMode: boolean
): HcbDonation | undefined {
    const expectedCents = Math.round(payee.amountDueMonthly * 100);
    return donations.find(
        (d) =>
            (d.amount_cents === expectedCents || (testMode && d.amount_cents === TEST_MODE_DONATION_CENTS)) &&
            isSameMonth(d.date, month) &&
            messageMatchesPayee(d.message, payee, paymentCode)
    );
}

// Matches an incoming disbursement transfer from the payee's own HCB org (source_event_id).
async function findTransferMatch(
    payee: Payee,
    month: string,
    transactions: HcbTransaction[]
): Promise<HcbTransaction | undefined> {
    if (!payee.hcbOrgSource) return undefined;

    const orgName = await getOrgName(payee.hcbOrgSource);
    if (!orgName) return undefined;

    const expectedCents = Math.round(payee.amountDueMonthly * 100);
    return transactions.find(
        (t) =>
            t.type === "transfer" &&
            t.amount_cents === expectedCents &&
            isSameMonth(t.date, month) &&
            t.memo.toLowerCase().includes(orgName.toLowerCase())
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
    testMode: boolean
): Promise<DetectedPayment | undefined> {
    const transfer = await findTransferMatch(payee, month, transactions);
    if (transfer) return { id: transfer.id, date: toDateOnly(transfer.date) };

    const donation = findDonationMatch(payee, month, donations, paymentCode, testMode);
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
        await Promise.all(payee.claudeUserIds.map((id) => demoteToNoClaude(id)));
        await updateRecords(PAYMENTS_TABLE, [{ id: payment.id, fields: { Demoted: true } }]);
        await updateRecords(
            CLAUDE_USERS_TABLE,
            payee.claudeUserIds.map((id) => ({ id, fields: { "account deactivated": true } }))
        );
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
    testMode: boolean,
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
        const detected = await detectPayment(payee, month, donations, transactions, undefined, testMode);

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
        const detected = await detectPayment(payee, month, donations, transactions, payment.paymentCode, testMode);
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

    const afterEscalation =
        payment.lateOne && payment.lateTwo ? payment : await escalateLate(payee, payment, month, dryRun, skipSlack);
    if (afterEscalation !== payment) recordUpdated = true;

    if (afterEscalation.lateOne && afterEscalation.lateTwo) {
        await deactivate(payee, afterEscalation, month, dryRun, skipSlack);
        recordUpdated = true;
    }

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

export function isBillingDay(): boolean {
    return new Date().getDate() === BILLING_DAY;
}

export async function checkMonthlyPayments(
    onlyEmail?: string,
    dryRun = false,
    skipSlack = dryRun
): Promise<MonthlyPaymentsSummary | undefined> {
    // Being scoped to a single payee (via onlyEmail) *is* test mode — this is index.ts's
    // TEST_MODE plumbed through as TEST_EMAIL. Test mode also skips the isBillingDay()
    // gate (so it can be run and re-run any day of the month) and accepts a real $1
    // donation as a stand-in for whatever the payee actually owes, so the whole matching
    // pipeline can be validated against production HCB data on demand — see
    // TEST_MODE_DONATION_CENTS.
    const testMode = Boolean(onlyEmail);

    if (!testMode && !isBillingDay()) return undefined;

    const modeLabel = dryRun ? " (DRY RUN)" : skipSlack ? " (Slack DMs suppressed)" : "";
    console.log(`[billing] Running monthly payment check${modeLabel}`);
    const userRecords = await getRecords(CLAUDE_USERS_TABLE);
    const emailById = new Map(userRecords.map((r) => [r.id, r.fields["Email"] as string]));

    const orgRecords = await getRecords(ORGS_TABLE);
    let payees = orgRecords
        .map((r) => parsePayee(r, emailById))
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
                processPayee(p, month, donations, transactions, existingPaymentCodes, testMode, dryRun, skipSlack)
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
