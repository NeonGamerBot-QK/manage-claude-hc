/**
 * DMs the Claude Users in the "HQ" and "Clubs" paying orgs (and only those two) their OWN payment
 * code and payment links. Billing is per person now, so each user gets one DM about their own
 * seat ($8 / $40 premium), never the group total. The message is exactly:
 *   sorry, here is ur payment code <code> and here are the links: <donate> | <transfer>
 *   followed by a bold line asking them to forward it to whoever pays for them.
 * Deactivated users, users without a Slack ID and users already paid this month are skipped; someone in both orgs is DMed once.
 *
 * Before quoting a code, it creates each person's payment record for the current month if one
 * doesn't exist yet (a real Airtable write, in test and --live modes; --dry only reports it), so
 * the message carries that month's PAY- code. Billing then sees the record and won't create
 * another. The code and links come from billing.ts (getUserPaymentInfo), identical to the ones
 * billing's own DMs use, so a payment made through them is detected automatically.
 *
 * Modes:
 *   (default)  test: redirects every DM to neon@hackclub.com so the message can be previewed
 *   --live     actually sends to the real recipients
 *   --dry      sends and writes nothing at all, just prints who would get what
 *
 * Requires AIRTABLE_API_KEY, AIRTABLE_BASE, SLACK_TOKEN, SLACK_APP_TOKEN, HCB_CLIENT_ID plus the "HCB token" Airtable row.
 */
import { getRecords, getRecord } from "../modules/airtable";
import { slackClient } from "../modules/slackApp";
import { ensureCurrentMonthPaymentRecord, getUserPaymentInfo } from "../modules/billing";
import { TRANSFER_CATEGORY_NOTE } from "../modules/hcb";

const ORGS_TABLE = process.env.AIRTABLE_ORGS_TABLE ?? "Claude Paying Orgs";
const CLAUDE_USERS_TABLE = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
// Matched by record ID, not name, so a renamed or look-alike org can never be picked up.
const TARGET_ORGS = [
    { id: "rec6ZMl3UbXxdFRRM", label: "HQ" },
    { id: "recUdRxJv3FImUgg0", label: "Clubs" },
];

const DRY_RUN = process.argv.includes("--dry");
const TEST_MODE = !process.argv.includes("--live");
const TEST_EMAIL = "neon@hackclub.com";

/** One Claude User to DM, identified by their Airtable record. */
interface Recipient {
    userId: string;
    email: string;
    slackId: string;
}

function buildMessage(info: { displayCode: string; donationUrl: string; transferUrl: string }): string {
    return `sorry, here is ur payment code ${info.displayCode} and here are the links: <${info.donationUrl}|Donate here> | <${info.transferUrl}|Transfer here>\n${TRANSFER_CATEGORY_NOTE}\n\n*if someone else pays for you forward this message to them*`;
}

/** Adds one org's members to the per-user recipient map, skipping deactivated users and users without a Slack ID. */
async function collectRecipients(orgId: string, recipients: Map<string, Recipient>): Promise<void> {
    const org = await getRecord(ORGS_TABLE, orgId);
    const memberIds = (org.fields["Claude Users"] as string[]) ?? [];
    const members = await Promise.all(memberIds.map((id) => getRecord(CLAUDE_USERS_TABLE, id)));

    for (const member of members) {
        const email = (member.fields["Email"] as string | undefined) ?? "(no email)";
        const slackId = member.fields["Slack ID"] as string | undefined;
        if (member.fields["account deactivated"]) {
            console.warn(`  [skip] ${email} — account deactivated`);
            continue;
        }
        if (!slackId) {
            console.warn(`  [skip] ${email} — no Slack ID`);
            continue;
        }
        recipients.set(member.id, { userId: member.id, email, slackId });
    }
}

let testSlackId: string | undefined;
if (TEST_MODE && !DRY_RUN) {
    const testUser = (await getRecords(CLAUDE_USERS_TABLE, { filterByFormula: `{Email} = "${TEST_EMAIL}"` }))[0];
    testSlackId = testUser?.fields["Slack ID"] as string | undefined;
    if (!testSlackId) {
        console.error(`Test mode — couldn't find a Claude User record for ${TEST_EMAIL} with a Slack ID set.`);
        process.exit(1);
    }
}
console.log(
    DRY_RUN
        ? "[dry run] nothing will be sent.\n"
        : TEST_MODE
          ? `[test mode] every DM is redirected to ${TEST_EMAIL}. Pass --live to send for real.\n`
          : "Sending live DMs…\n"
);

const recipients = new Map<string, Recipient>(); // keyed by Claude User record ID, so nobody is DMed twice

for (const target of TARGET_ORGS) {
    const org = await getRecord(ORGS_TABLE, target.id);
    const orgLabel = String(org.fields["Paid From"] ?? "").trim();
    if (orgLabel.toLowerCase() !== target.label.toLowerCase()) {
        console.error(`Record ${target.id} is "${orgLabel}", expected "${target.label}" — refusing to send.`);
        process.exit(1);
    }
    await collectRecipients(target.id, recipients);
}

console.log(`${recipients.size} Claude User(s) to DM\n`);

for (const recipient of recipients.values()) {
    const record = await ensureCurrentMonthPaymentRecord(recipient.userId, DRY_RUN);
    if (record.created) console.log(`${recipient.email}: created this month's payment record (PAY-${record.paymentCode})`);
    if (record.paid) {
        console.log(`[skip] ${recipient.email} — already paid for this month\n`);
        continue;
    }
    if (DRY_RUN && !record.paymentCode) {
        console.log(`[dry run] ${recipient.email}: would create this month's payment record and DM ${recipient.slackId}\n`);
        continue;
    }

    const info = await getUserPaymentInfo(recipient.userId);
    const message = buildMessage(info);
    if (DRY_RUN) {
        console.log(`[would send] ${recipient.email} (${recipient.slackId}), $${info.amountDueMonthly}/mo\n  ${message}\n`);
        continue;
    }
    try {
        const channel = TEST_MODE ? testSlackId! : recipient.slackId;
        await slackClient.chat.postMessage({ channel, text: message });
        // Follow-up message so the pay code stands out and is easy to copy.
        await slackClient.chat.postMessage({ channel, text: `*:siren-real: :arrow_right: ${info.displayCode} :arrow_left: :siren-real:*` });
        console.log(`[sent] ${recipient.email} (${recipient.slackId}), $${info.amountDueMonthly}/mo${TEST_MODE ? ` — previewed to ${TEST_EMAIL}` : ""}`);
    } catch (err) {
        console.error(`[error] ${recipient.email}:`, err);
    }
}

console.log("Done.");
process.exit(0);
