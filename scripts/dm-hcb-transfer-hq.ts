/**
 * Sends a Slack DM to every Claude User in the "HQ" paying org, letting them know that
 * starting October they need to transfer their own monthly Claude payment via HCB
 * themselves — this is new as of the recent HCB OAuth app migration. Each DM quotes
 * that member's own rate ($40/mo if their "premium" checkbox is set, $8/mo otherwise),
 * not the org's combined "Amount Due Monthly" total.
 *
 * Test mode (--test, default): redirects every DM to neon@hackclub.com instead of the
 * real recipient, so the message can be previewed before sending for real. Pass --live
 * to actually send to each real member.
 *
 * Requires AIRTABLE_API_KEY, AIRTABLE_BASE, SLACK_TOKEN, SLACK_APP_TOKEN in env.
 */
import { getRecords, getRecord } from "../modules/airtable";
import { slackClient } from "../modules/slackApp";

const ORGS_TABLE = process.env.AIRTABLE_ORGS_TABLE ?? "Claude Paying Orgs";
const CLAUDE_USERS_TABLE = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
const HQ_ORG_LABEL = "HQ";
const START_MONTH_LABEL = "October";
const NEON_SLACK_ID = "U07L45W79E1";

const TEST_MODE = !process.argv.includes("--live");
const TEST_EMAIL = "neon@hackclub.com";

function buildBlocks(amountDue: number) {
    return [
        {
            type: "header",
            text: { type: "plain_text", text: "Claude payments: monthly HCB transfer needed" },
        },
        {
            type: "section",
            text: {
                type: "mrkdwn",
                text: `Hey! Starting *${START_MONTH_LABEL}*, HQ (as in you) needs to transfer *$${amountDue}/mo* to HCB to cover Claude usage — this used to happen automatically, but changed with our recent HCB setup migration, so it now needs to be sent manually each month.`,
            },
        },
        {
            type: "context",
            elements: [{ type: "mrkdwn", text: `If you have any questions, DM <@${NEON_SLACK_ID}>.` }],
        },
    ];
}

async function sendDm(slackId: string, amountDue: number): Promise<void> {
    await slackClient.chat.postMessage({
        channel: slackId,
        text: `Action needed: transfer $${amountDue}/mo to HCB starting ${START_MONTH_LABEL}.`,
        blocks: buildBlocks(amountDue),
    });
}

const orgRecords = await getRecords(ORGS_TABLE, { filterByFormula: `{Paid From} = "${HQ_ORG_LABEL}"` });
const org = orgRecords[0];
if (!org) {
    console.error(`No "${HQ_ORG_LABEL}" org record found in "${ORGS_TABLE}".`);
    process.exit(1);
}

const memberIds = (org.fields["Claude Users"] as string[]) ?? [];
if (memberIds.length === 0) {
    console.log(`"${HQ_ORG_LABEL}" has no linked Claude Users — nothing to send.`);
    process.exit(0);
}

const members = await Promise.all(memberIds.map((id) => getRecord(CLAUDE_USERS_TABLE, id)));

let testSlackId: string | undefined;
if (TEST_MODE) {
    const testUserRecords = await getRecords(CLAUDE_USERS_TABLE, { filterByFormula: `{Email} = "${TEST_EMAIL}"` });
    testSlackId = testUserRecords[0]?.fields["Slack ID"] as string | undefined;
    if (!testSlackId) {
        console.error(`Test mode — couldn't find a Claude User record for ${TEST_EMAIL} with a Slack ID set.`);
        process.exit(1);
    }
    console.log(`[test mode] Would DM ${members.length} member(s) of "${HQ_ORG_LABEL}" — redirecting every message to ${TEST_EMAIL} for preview. Pass --live to actually send.\n`);
} else {
    console.log(`Sending DMs to ${members.length} member(s) of "${HQ_ORG_LABEL}"…\n`);
}

for (const member of members) {
    const email = (member.fields["Email"] as string | undefined) ?? "(no email)";
    const slackId = member.fields["Slack ID"] as string | undefined;

    if (!slackId) {
        console.warn(`  [skip] ${email} — no Slack ID`);
        continue;
    }

    const targetSlackId = TEST_MODE ? testSlackId! : slackId;
    const amountDue = member.fields["premium"] ? 40 : 8;

    try {
        await sendDm(targetSlackId, amountDue);
        console.log(`  [sent] ${email} (${slackId}) — $${amountDue}/mo${TEST_MODE ? ` — previewed to ${TEST_EMAIL}` : ""}`);
    } catch (err) {
        console.error(`  [error] ${email}:`, err);
    }
}

console.log("\nDone.");
