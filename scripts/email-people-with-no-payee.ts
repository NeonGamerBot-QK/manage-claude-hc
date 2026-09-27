import { getRecords } from "../modules/airtable";

const TABLE = "Claude Users";
const SLACK_TOKEN = process.env.SLACK_TOKEN!;

const BLOCKS = [
    {
        type: "header",
        text: {
            type: "plain_text",
            text: "Action needed: Who is paying for your Claude?",
        },
    },
    {
        type: "section",
        text: {
            type: "mrkdwn",
            text: "Hey! We don't have anyone listed as paying for your Claude account right now. We need you to sort this out so we can keep track of costs properly.",
        },
    },
    {
        type: "section",
        text: {
            type: "mrkdwn",
            text: "*Here's what to do:*\n1. Donate $8/month to HQ Claude Clearinghouse or transfer it from an HCB org (like your ysws/ysws fund) monthly\n2. Open <https://hcbscan.3kh0.net/app/org/org_vgu5XP|HQ Claude Clearinghouse on HCB Scan>, find your transfer or donation, and copy the link\n3. Send that link to <@U07L45W79E1> or drop it in <#C0AQ6K3SA6S> And tell us whos paying for your claude (is it you or someone else!)",
        },
    },
];

async function slackApi(method: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const res = await fetch(`https://slack.com/api/${method}`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${SLACK_TOKEN}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
    });
    return res.json();
}

/**
 * Open a DM with a Slack user by ID and send them a Block Kit message.
 * @param slackId - The user's Slack member ID
 */
async function sendDm(slackId: string): Promise<void> {
    const dmRes = await slackApi("conversations.open", { users: slackId });
    if (!dmRes.ok) {
        console.warn(`  [skip] Could not open DM for ${slackId}: ${dmRes.error}`);
        return;
    }

    const channelId = (dmRes.channel as { id: string }).id;

    const msgRes = await slackApi("chat.postMessage", {
        channel: channelId,
        text: "Action needed: Who is paying your Claude?",
        blocks: BLOCKS,
    });
    if (!msgRes.ok) {
        console.warn(`  [fail] ${slackId}: ${msgRes.error}`);
    } else {
        console.log(`  [sent] ${slackId}`);
    }
}

const records = await getRecords(TABLE, {
    fields: ["Email", "Slack ID", "Claude Paying Orgs"],
});

const noPayee = records.filter(r => {
    const orgs = r.fields["Claude Paying Orgs"];
    return !orgs || (Array.isArray(orgs) && orgs.length === 0);
});

console.log(`Sending Slack DMs to ${noPayee.length} user(s) with no Claude Paying Org…\n`);

for (const r of noPayee) {
    const slackId = r.fields["Slack ID"] as string | undefined;
    if (!slackId) {
        const email = r.fields["Email"] || "(no email)";
        console.warn(`  [skip] No Slack ID for ${email}`);
        continue;
    }
    try {

        await sendDm(slackId);
    } catch (err) {
        console.error(`  [error] ${slackId}:`, err);
    }
}

console.log("\nDone.");
