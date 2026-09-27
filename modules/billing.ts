import { getRecords, getRecord, createRecords, updateRecords } from "./airtable";
import { demoteToNoClaude } from "./claude";
import { sendSlackDm } from "./slack";
import { getHqDonationLink, getHqDonations, getHqTransactions, getOrgName } from "./hcb";
import type { HcbDonation, HcbTransaction, PaymentSource } from "./hcb";
import type Airtable from "airtable";

const BILLING_DAY = parseInt(process.env.BILLING_DAY ?? "1", 10);
const CLAUDE_USERS_TABLE = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
const ORGS_TABLE = process.env.AIRTABLE_ORGS_TABLE ?? "Claude Paying Orgs";
const PAYMENTS_TABLE = process.env.AIRTABLE_PAYMENTS_TABLE ?? "Payments";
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
}

interface PaymentRecord {
    id: string;
    month: string;
    paid: boolean;
    lateOne: boolean;
    lateTwo: boolean;
    demoted: boolean;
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

async function buildDonationUrl(payee: Payee, leadPayeeEmail: string, month: string): Promise<string> {
    const baseLink = await getHqDonationLink();
    const url = new URL(baseLink);
    const localPart = leadPayeeEmail.split("@")[0];

    url.searchParams.set("message", `Claude payment for ${payee.label} — ${month}`);
    url.searchParams.set("goods", "true");
    url.searchParams.set("amount", String(Math.round(payee.amountDueMonthly * 100)));
    url.searchParams.set("email", leadPayeeEmail);
    url.searchParams.set("name", `${localPart} [hq-claude-donation]`);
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

async function notify(payee: Payee, month: string, headline: string, skipSlack = false): Promise<void> {
    if (!payee.payingSlackId) {
        console.warn(`[billing] ${payee.label}: no lead payee Slack ID on file, skipping DM`);
        return;
    }
    const leadPayeeEmail = payee.claudeUserEmails[0] ?? "unknown@hackclub.com";
    const donationLink = await buildDonationUrl(payee, leadPayeeEmail, month);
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

// HCB's public API exposes only the donor's freeform name, not their email — so we tag the
// "name" field on our own donation links (DONATION_TAG) for a reliable match on new donations,
// and fall back to a looser email/label match for legacy or recurring donations we didn't tag.
function nameMatchesPayee(name: string, payee: Payee): boolean {
    const normalized = name.toLowerCase();
    if (normalized.includes(DONATION_TAG.toLowerCase())) return true;
    if (payee.claudeUserEmails.some((email) => normalized.includes(email.split("@")[0].toLowerCase()))) return true;
    return normalized.includes(payee.label.toLowerCase());
}

// Matches a donation made via the hq donation page — covers both fresh donations tagged with
// DONATION_TAG and pre-existing/recurring monthly donations that predate this system.
function findDonationMatch(payee: Payee, month: string, donations: HcbDonation[]): HcbDonation | undefined {
    const expectedCents = Math.round(payee.amountDueMonthly * 100);
    return donations.find(
        (d) => d.amount_cents === expectedCents && isSameMonth(d.date, month) && nameMatchesPayee(d.donor.name, payee)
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

async function detectPayment(
    payee: Payee,
    month: string,
    donations: HcbDonation[],
    transactions: HcbTransaction[]
): Promise<{ id: string; date: string } | undefined> {
    const transfer = await findTransferMatch(payee, month, transactions);
    if (transfer) return { id: transfer.id, date: toDateOnly(transfer.date) };

    const donation = findDonationMatch(payee, month, donations);
    if (donation) return { id: donation.id, date: toDateOnly(donation.date) };

    return undefined;
}

async function createPaymentRecord(
    payee: Payee,
    month: string,
    detected: { id: string; date: string } | undefined,
    dryRun = false,
    skipSlack = dryRun
): Promise<void> {
    const fields: Airtable.FieldSet = { Month: month, payee: [payee.id], person: payee.claudeUserIds };
    if (detected) {
        fields["date of payment"] = detected.date;
        fields["txn"] = detected.id;
    }

    if (dryRun) {
        console.log(`[billing] DRY RUN — would create ${month} payment record for ${payee.label}`);
    } else {
        await createRecords(PAYMENTS_TABLE, [fields]);
    }

    if (detected) {
        console.log(
            `[billing] ${payee.label}: ${dryRun ? "would create" : "created"} ${month} payment record, already paid via ${detected.id}`
        );
        await notify(payee, month, `Thanks! We found your Claude payment for *${month}* and marked it paid.`, skipSlack);
        return;
    }

    console.log(`[billing] ${payee.label}: ${dryRun ? "would create" : "created"} ${month} payment record`);
    await notify(
        payee,
        month,
        `Hey! We just started tracking your Claude payment for *${month}* — no payment is on file yet, so make sure you're paid up to keep Claude access for your group.`,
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
        skipSlack
    );
}

async function processPayee(
    rawPayee: Payee,
    month: string,
    donations: HcbDonation[],
    transactions: HcbTransaction[],
    dryRun = false,
    skipSlack = dryRun
): Promise<PayeeOutcome | undefined> {
    if (rawPayee.claudeUserIds.length === 0) return undefined;

    const payee: Payee = { ...rawPayee, payingSlackId: await resolveSlackId(rawPayee) };

    let payment = await findPaymentForMonth(payee, month);

    if (!payment) {
        const detected = await detectPayment(payee, month, donations, transactions);
        await createPaymentRecord(payee, month, detected, dryRun, skipSlack);
        return { payee, updated: true, paid: Boolean(detected) };
    }

    let recordUpdated = false;

    if (!payment.paid) {
        const detected = await detectPayment(payee, month, donations, transactions);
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
    if (!isBillingDay()) return undefined;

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
    const [donations, transactions] = await Promise.all([getHqDonations(since), getHqTransactions(since)]);
    const outcomes = (
        await Promise.all(payees.map((p) => processPayee(p, month, donations, transactions, dryRun, skipSlack)))
    ).filter((o): o is PayeeOutcome => o !== undefined);
    console.log(`[billing] Done — processed ${payees.length} payees for ${month}`);

    return {
        month,
        updatedCount: outcomes.filter((o) => o.updated).length,
        paid: outcomes.filter((o) => o.paid).map((o) => o.payee),
        missing: outcomes.filter((o) => !o.paid).map((o) => o.payee),
    };
}
