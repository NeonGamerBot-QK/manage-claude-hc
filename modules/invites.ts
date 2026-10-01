/**
 * Pending Claude invites: an admin submits the "Add Claude user" form, the invitee pays for
 * their seat first, and only then is the admin told to create the actual Claude account.
 *
 * A pending invite is stored in existing Airtable tables, with no schema changes:
 *  - a Claude Users row for the invitee that is NOT yet linked to any Claude Paying Org
 *    (so the group's monthly bill is unaffected until they've paid), and
 *  - a Payments row with an INV-prefixed PAY- code, the current Month, `payee` = the chosen
 *    group, `person` = the invitee, and no date of payment. billing.ts recognises the INV
 *    prefix (isInviteCode) and never treats the row as the group's monthly bill.
 * "Pending" = that Payments row is unpaid, has an invite code, and its person has no org yet.
 */
import { getRecord, getRecords, createRecords, updateRecords, deleteRecords } from "./airtable";
import { generatePaymentCode, fetchExistingCodes, INVITE_CODE_PREFIX } from "./paymentCodes";
import { currentMonthLabel } from "./billing";
import { getHqDonationLink, getHqDonations, getHqTransactions } from "./hcb";
import type { HcbDonation, HcbTransaction } from "./hcb";
import { sendSlackDm, inviteToChannel } from "./slack";
import { ADMIN_SLACK_ID } from "./config";
import type Airtable from "airtable";

const CLAUDE_USERS_TABLE = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
const ORGS_TABLE = process.env.AIRTABLE_ORGS_TABLE ?? "Claude Paying Orgs";
const PAYMENTS_TABLE = process.env.AIRTABLE_PAYMENTS_TABLE ?? "Payments";
const PAYMENT_CODE_FIELD = "payment-id-confirmation";
const DONATION_TAG = "[hq-claude-donation]";
// Channel everyone with a paid Claude seat gets invited to.
const CLAUDE_CHANNEL_ID = "C0AQ6K3SA6S";

// Matches the prices shown in the Add Claude user form and the Airtable seat formula.
const SEAT_PRICE_USD = 8;
const PREMIUM_SEAT_PRICE_USD = 40;

export interface NewInvite {
    email: string;
    slackId: string | undefined;
    orgId: string;
    orgLabel: string;
    premium: boolean;
}

export interface PendingInvite {
    paymentRecordId: string;
    paymentCode: string;
    createdAt: Date;
    userId: string;
    email: string;
    slackId: string | undefined;
    premium: boolean;
    orgId: string;
}

export interface InviteCheckSummary {
    /** Pending invites with no matching HCB payment yet. */
    waiting: PendingInvite[];
    /** Invites whose payment was found this run (completed, or just logged in a dry run). */
    paid: PendingInvite[];
}

export interface CreatedInvite {
    paymentCode: string;
    paymentUrl: string;
    amountUsd: number;
}

function getSeatPrice(premium: boolean): number {
    return premium ? PREMIUM_SEAT_PRICE_USD : SEAT_PRICE_USD;
}

/** The message HCB must carry for a payment to count; messageHasCode() checks for it. */
function buildPaymentMessage(email: string, paymentCode: string): string {
    return `Claude seat for ${email} (PAY-${paymentCode})`;
}

function messageHasCode(message: string, paymentCode: string): boolean {
    return message.includes(`PAY-${paymentCode}`);
}

async function buildPaymentUrl(email: string, paymentCode: string, amountUsd: number): Promise<string> {
    const url = new URL(await getHqDonationLink());
    url.searchParams.set("message", buildPaymentMessage(email, paymentCode));
    url.searchParams.set("goods", "true");
    url.searchParams.set("amount", String(Math.round(amountUsd * 100)));
    url.searchParams.set("email", email);
    url.searchParams.set("name", `${email.split("@")[0]} ${DONATION_TAG}`);
    return url.toString();
}

/** HCB transfer form for people paying from their own HCB org; findInvitePayment matches its memo. */
function buildDisbursementUrl(email: string, paymentCode: string, amountUsd: number): string {
    const url = new URL("https://hcb.hackclub.com/disbursements/new");
    url.searchParams.set("event_id", "hq-claude-clearinghouse");
    url.searchParams.set("amount", String(Math.round(amountUsd * 100)));
    url.searchParams.set("message", buildPaymentMessage(email, paymentCode));
    return url.toString();
}

/**
 * Creates the pending invite (unlinked Claude Users row + unpaid Payments row) and DMs the
 * invitee a payment link. If they have no Slack ID on file, the admin gets the link to
 * forward instead. The admin is NOT told to create the Claude account until payment lands.
 *
 * @throws if either Airtable write fails; a half-created invite is rolled back first.
 */
export async function createPendingInvite(invite: NewInvite): Promise<CreatedInvite> {
    const userFields: Airtable.FieldSet = { Email: invite.email };
    if (invite.slackId) userFields["Slack ID"] = invite.slackId;
    if (invite.premium) userFields["premium"] = true;

    const [userRecord] = await createRecords(CLAUDE_USERS_TABLE, [userFields]);
    if (!userRecord) throw new Error(`Airtable did not return the created ${CLAUDE_USERS_TABLE} record.`);

    const existingCodes = await fetchExistingCodes(PAYMENTS_TABLE, PAYMENT_CODE_FIELD);
    const paymentCode = `${INVITE_CODE_PREFIX}${generatePaymentCode(existingCodes)}`;

    try {
        await createRecords(PAYMENTS_TABLE, [
            { Month: currentMonthLabel(), payee: [invite.orgId], person: [userRecord.id], [PAYMENT_CODE_FIELD]: paymentCode },
        ]);
    } catch (err) {
        // Don't leave an orphaned user row that nothing will ever track.
        await deleteRecords(CLAUDE_USERS_TABLE, [userRecord.id]).catch((cleanupErr) =>
            console.error(`[invites] failed to roll back user row ${userRecord.id}:`, cleanupErr)
        );
        throw err;
    }

    const amountUsd = getSeatPrice(invite.premium);
    const paymentUrl = await buildPaymentUrl(invite.email, paymentCode, amountUsd);
    const transferUrl = buildDisbursementUrl(invite.email, paymentCode, amountUsd);

    if (invite.slackId) {
        await sendSlackDm(
            invite.slackId,
            `You've been invited to Hack Club's Claude. To get your seat, pay *$${amountUsd}* here:\n<${paymentUrl}|Donate here>\n*Have your own HCB org?* <${transferUrl}|Transfer here instead>\n\nKeep the payment message as-is — it contains your payment code (PAY-${paymentCode}). You'll get a DM once it's received.`
        );
    } else {
        await sendSlackDm(
            ADMIN_SLACK_ID,
            `No Slack account was found for ${invite.email}, so I couldn't DM them. Forward them this payment link ($${amountUsd}, code PAY-${paymentCode}):\nDonate: ${paymentUrl}\nHCB transfer: ${transferUrl}`
        );
    }

    return { paymentCode, paymentUrl, amountUsd };
}

/** Unpaid Payments rows with an invite code and a person + payee, whose person has no org yet. */
export async function fetchPendingInvites(): Promise<PendingInvite[]> {
    const rows = await getRecords(PAYMENTS_TABLE, {
        filterByFormula: `AND(LEFT({${PAYMENT_CODE_FIELD}}, ${INVITE_CODE_PREFIX.length}) = "${INVITE_CODE_PREFIX}", {date of payment} = "")`,
    });

    const invites: PendingInvite[] = [];
    for (const row of rows) {
        const userId = ((row.fields["person"] as string[] | undefined) ?? [])[0];
        const orgId = ((row.fields["payee"] as string[] | undefined) ?? [])[0];
        if (!userId || !orgId) continue; // plain code-only placeholder rows aren't invites

        const user = await getRecord(CLAUDE_USERS_TABLE, userId);
        const alreadyInOrg = ((user.fields["Claude Paying Orgs"] as string[] | undefined) ?? []).length > 0;
        if (alreadyInOrg) continue;

        invites.push({
            paymentRecordId: row.id,
            paymentCode: row.fields[PAYMENT_CODE_FIELD] as string,
            createdAt: new Date((row as unknown as { _rawJson: { createdTime: string } })._rawJson.createdTime),
            userId,
            email: (user.fields["Email"] as string) ?? userId,
            slackId: user.fields["Slack ID"] as string | undefined,
            premium: Boolean(user.fields["premium"]),
            orgId,
        });
    }
    return invites;
}

/** Finds the HCB donation or transfer paying for this invite: exact amount + its PAY- code. */
function findInvitePayment(
    invite: PendingInvite,
    donations: HcbDonation[],
    transactions: HcbTransaction[]
): { id: string; date: string } | undefined {
    const expectedCents = Math.round(getSeatPrice(invite.premium) * 100);

    const donation = donations.find(
        (d) => !d.refunded && d.amount_cents === expectedCents && messageHasCode(d.message, invite.paymentCode)
    );
    if (donation) return { id: donation.id, date: donation.date.slice(0, 10) };

    const transfer = transactions.find(
        (t) => t.type === "transfer" && t.amount_cents === expectedCents && messageHasCode(t.memo, invite.paymentCode)
    );
    return transfer ? { id: transfer.id, date: transfer.date.slice(0, 10) } : undefined;
}

/** Invites the payer to the Claude channel; returns a line for the admin DM saying how it went. */
async function inviteToClaudeChannel(invite: PendingInvite): Promise<string> {
    if (!invite.slackId) return `_Couldn't invite them to <#${CLAUDE_CHANNEL_ID}> — no Slack ID on file._`;

    const result = await inviteToChannel(invite.slackId, CLAUDE_CHANNEL_ID);
    return result.ok
        ? `_<@${invite.slackId}>: ${result.detail} <#${CLAUDE_CHANNEL_ID}>._`
        : `_Couldn't invite <@${invite.slackId}> to <#${CLAUDE_CHANNEL_ID}> (${result.detail}) — add them manually._`;
}

export async function completeInvite(invite: PendingInvite, payment: { id: string; date: string }): Promise<void> {
    const org = await getRecord(ORGS_TABLE, invite.orgId);
    const orgLabel = (org.fields["Paid From"] as string) ?? invite.orgId;

    // Link the org first, then stamp the payment: the payment stamp is what stops this
    // invite from being picked up as "pending" again, so it must be the last write.
    await updateRecords(CLAUDE_USERS_TABLE, [{ id: invite.userId, fields: { "Claude Paying Orgs": [invite.orgId] } }]);
    await updateRecords(PAYMENTS_TABLE, [
        { id: invite.paymentRecordId, fields: { "date of payment": payment.date, txn: payment.id } },
    ]);
    console.log(`[invites] ${invite.email} paid (${payment.id}) — linked to ${orgLabel}`);

    const channelNote = await inviteToClaudeChannel(invite);

    await sendSlackDm(
        ADMIN_SLACK_ID,
        `✅ ${invite.email} has paid for Claude (group: *${orgLabel}*${invite.premium ? ", premium" : ""}, HCB ${payment.id}). Go create their Claude account now — then run scripts/upsert-claude-uuids.ts so their Claude UUID is on file.\n${channelNote}`
    );
    if (invite.slackId) {
        await sendSlackDm(invite.slackId, `Thanks — your Claude payment was received! Your account is being set up and you'll get an invite soon.`);
    }
}

/**
 * Same-amount payments dated on/after the invite was created that don't carry any invite
 * code — usually someone who paid without using the pre-filled link. Never auto-accepted
 * (anyone could pay $8 without our code); logged so an admin can confirm and complete it
 * by hand with scripts/complete-invite.ts.
 */
function findUnmatchedCandidates(
    invite: PendingInvite,
    donations: HcbDonation[],
    transactions: HcbTransaction[]
): { id: string; date: string; label: string }[] {
    const expectedCents = Math.round(getSeatPrice(invite.premium) * 100);
    const createdDate = invite.createdAt.toISOString().slice(0, 10);
    const noInviteCode = (text: string) => !text.includes(`PAY-${INVITE_CODE_PREFIX}`);

    return [
        ...donations
            .filter((d) => !d.refunded && d.amount_cents === expectedCents && d.date.slice(0, 10) >= createdDate && noInviteCode(d.message))
            .map((d) => ({ id: d.id, date: d.date.slice(0, 10), label: `donation from ${d.donor.name}` })),
        ...transactions
            .filter((t) => t.type === "transfer" && t.amount_cents === expectedCents && t.date.slice(0, 10) >= createdDate && noInviteCode(t.memo))
            .map((t) => ({ id: t.id, date: t.date.slice(0, 10), label: t.memo })),
    ];
}

/** One-line description of a pending invite for log output. */
export function describeInvite(invite: PendingInvite): string {
    return `${invite.email} (PAY-${invite.paymentCode}, $${getSeatPrice(invite.premium)})`;
}

/**
 * Checks HCB for payments against every pending invite and completes the ones that paid.
 * With dryRun, only logs what it would do (no Airtable writes, no DMs).
 * @returns which invites are still waiting and which were found paid this run.
 */
export async function checkPendingInvites(dryRun = false): Promise<InviteCheckSummary> {
    const summary: InviteCheckSummary = { waiting: [], paid: [] };
    const pending = await fetchPendingInvites();
    if (pending.length === 0) return summary;

    // HCB transactions only carry a date (no time), which parses as midnight UTC — so start the
    // lookback at the beginning of the oldest invite's day, or a transfer made the same day as
    // the invite would be filtered out as "older" than it.
    const oldestCreatedAt = new Date(Math.min(...pending.map((p) => p.createdAt.getTime())));
    const since = new Date(oldestCreatedAt.toISOString().slice(0, 10));
    const [donations, transactions] = await Promise.all([getHqDonations(since), getHqTransactions(since)]);

    for (const invite of pending) {
        const payment = findInvitePayment(invite, donations, transactions);
        if (!payment) {
            summary.waiting.push(invite);
            for (const candidate of findUnmatchedCandidates(invite, donations, transactions)) {
                console.log(
                    `[invites] ${invite.email}: possible payment with no invite code — ${candidate.id} (${candidate.label}, ${candidate.date}). If it's theirs: bun scripts/complete-invite.ts ${invite.email} ${candidate.id}`
                );
            }
            continue;
        }
        summary.paid.push(invite);

        if (dryRun) {
            console.log(`[invites] DRY RUN — would complete invite for ${invite.email} (payment ${payment.id})`);
            continue;
        }
        try {
            await completeInvite(invite, payment);
        } catch (err) {
            console.error(`[invites] failed to complete invite for ${invite.email}:`, err);
        }
    }

    return summary;
}
