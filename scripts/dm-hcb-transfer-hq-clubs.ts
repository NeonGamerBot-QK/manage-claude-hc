/**
 * DMs the people in the "HQ" and "Clubs" paying orgs (and only those two) their group's
 * payment code and payment links. The message is exactly:
 *   sorry, here is ur payment code <code> and here are the links: <donate> | <transfer>
 *
 * Before quoting a code, it creates each group's payment record for the current month if one
 * doesn't exist yet (a real Airtable write, in test and --live modes; --dry only reports it), so
 * the message carries that month's PAY- code. Billing then sees the record and won't create
 * another. The code and links come from billing.ts (getGroupPaymentInfo), identical to the ones
 * billing's own DMs use, so a payment made through them is detected automatically.
 * Amounts are the GROUP total (each member's $8 / $40 premium rate summed), not per person.
 *
 * Who receives it:
 *   (default)     every member of each group, one DM per group they're in
 *   --lead-only   only each group's lead payee (the "paying slack ID", else the first member)
 *
 * Modes:
 *   (default)  test: redirects every DM to neon@hackclub.com so the message can be previewed
 *   --live     actually sends to the real recipients
 *   --dry      sends and writes nothing at all, just prints who would get what
 *
 * Requires AIRTABLE_API_KEY, AIRTABLE_BASE, SLACK_TOKEN, SLACK_APP_TOKEN, HCB creds in creds.json.
 */
import { getRecords, getRecord } from "../modules/airtable";
import { slackClient } from "../modules/slackApp";
import { ensureCurrentMonthPaymentRecord, getGroupPaymentInfo, type GroupPaymentInfo } from "../modules/billing";

const ORGS_TABLE = process.env.AIRTABLE_ORGS_TABLE ?? "Claude Paying Orgs";
const CLAUDE_USERS_TABLE = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
// Matched by record ID, not name, so a renamed or look-alike org can never be picked up.
const TARGET_ORGS = [
    { id: "rec6ZMl3UbXxdFRRM", label: "HQ" },
    { id: "recUdRxJv3FImUgg0", label: "Clubs" },
];

const DRY_RUN = process.argv.includes("--dry");
const TEST_MODE = !process.argv.includes("--live");
const LEAD_ONLY = process.argv.includes("--lead-only");
const TEST_EMAIL = "neon@hackclub.com";

interface Recipient {
    email: string;
    slackId: string;
}

function buildMessage(info: GroupPaymentInfo): string {
    return `sorry, here is ur payment code ${info.displayCode} and here are the links: <${info.donationUrl}|Donate here> | <${info.transferUrl}|Transfer here>`;
}

/** The people to DM for one group: every member with a Slack ID, or just the lead payee. */
async function getRecipients(orgId: string, info: GroupPaymentInfo): Promise<Recipient[]> {
    const org = await getRecord(ORGS_TABLE, orgId);
    const members = await Promise.all(((org.fields["Claude Users"] as string[]) ?? []).map((id) => getRecord(CLAUDE_USERS_TABLE, id)));

    const recipients: Recipient[] = [];
    for (const member of members) {
        const email = (member.fields["Email"] as string | undefined) ?? "(no email)";
        const slackId = member.fields["Slack ID"] as string | undefined;
        if (!slackId) {
            console.warn(`  [skip] ${email} — no Slack ID`);
            continue;
        }
        recipients.push({ email, slackId });
    }
    return LEAD_ONLY ? recipients.filter((r) => r.slackId === info.leadSlackId) : recipients;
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

for (const target of TARGET_ORGS) {
    const org = await getRecord(ORGS_TABLE, target.id);
    const orgLabel = String(org.fields["Paid From"] ?? "").trim();
    if (orgLabel.toLowerCase() !== target.label.toLowerCase()) {
        console.error(`Record ${target.id} is "${orgLabel}", expected "${target.label}" — refusing to send.`);
        process.exit(1);
    }

    const record = await ensureCurrentMonthPaymentRecord(target.id, DRY_RUN);
    if (record.created) console.log(`${target.label}: created this month's payment record (PAY-${record.paymentCode})`);
    else if (DRY_RUN && !record.paymentCode) console.log(`${target.label}: [dry run] would create this month's payment record`);

    const info = await getGroupPaymentInfo(target.id);
    const message = buildMessage(info);
    const recipients = await getRecipients(target.id, info);
    console.log(`${target.label}: ${info.displayCode}, $${info.amountDueMonthly}/mo, ${recipients.length} recipient(s)`);
    console.log(`  message: ${message}\n`);

    for (const recipient of recipients) {
        if (DRY_RUN) {
            console.log(`  [would send] ${recipient.email} (${recipient.slackId})`);
            continue;
        }
        try {
            await slackClient.chat.postMessage({ channel: TEST_MODE ? testSlackId! : recipient.slackId, text: message });
            console.log(`  [sent] ${recipient.email} (${recipient.slackId})${TEST_MODE ? ` — previewed to ${TEST_EMAIL}` : ""}`);
        } catch (err) {
            console.error(`  [error] ${recipient.email}:`, err);
        }
    }
    console.log();
}

console.log("Done.");
process.exit(0);
