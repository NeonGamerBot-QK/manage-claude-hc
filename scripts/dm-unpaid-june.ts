/**
 * Sends a Slack DM to every Claude User who has no June 2026 payment,
 * asking them to send neon their HCBScan transaction link within 7 days
 * or have their Claude access turned off.
 *
 * Requires AIRTABLE_API_KEY, AIRTABLE_BASE, and SLACK_TOKEN in env.
 */

import { getRecords } from "../modules/airtable";

const SLACK_TOKEN = process.env.SLACK_TOKEN!;

function buildBlocks(amountDue: number) {
    return [
        {
            type: "header",
            text: {
                type: "plain_text",
                text: "Action needed: June Claude payment",
            },
        },
        {
            type: "section",
            text: {
                type: "mrkdwn",
                text: `Hey! We don't have a June 2026 payment on record for your Claude account. You owe *$${amountDue}* for this month.`,
            },
        },
        {
            type: "section",
            text: {
                type: "mrkdwn",
                text: "*Please DM <@U07L45W79E1> your payment proof link (or pay if you havent alr,,) within 7 days* — otherwise your Claude access will be turned off until you dm neon.\n\nTo get your link:\n1. Go to <https://hcbscan.3kh0.net/app/org/org_vgu5XP|HCB Scan> and find your transaction or donation for Claude this month\n2. Copy the direct link to that transaction (e.g. hcbscan.3kh0.net/txn/...)\n3. DM that link to <@U07L45W79E1>",
            },
        },
        {
            type: "context",
            elements: [
                {
                    type: "mrkdwn",
                    text: "Questions? Reach out to <@U07L45W79E1> or in hq-claude.",
                },
            ],
        },
    ];
}

async function slackApi(
    method: string,
    body: Record<string, unknown>
): Promise<Record<string, unknown>> {
    const res = await fetch(`https://slack.com/api/${method}`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${SLACK_TOKEN}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
    });
    return res.json() as Promise<Record<string, unknown>>;
}

/**
 * Open a DM channel with a Slack user and send the Block Kit message.
 * @param slackId - The user's Slack member ID
 * @param email - Used only for logging
 * @param amountDue - Amount owed in dollars ($8 standard, $40 premium)
 */
async function sendDm(slackId: string, email: string, amountDue: number): Promise<void> {
    const dmRes = await slackApi("conversations.open", { users: slackId });
    if (!dmRes.ok) {
        console.warn(`  [skip] ${email} — could not open DM: ${dmRes.error}`);
        return;
    }

    const channelId = (dmRes.channel as { id: string }).id;

    const msgRes = await slackApi("chat.postMessage", {
        channel: channelId,
        text: "Action needed: send neon your June Claude payment proof within 7 days or your access will be turned off.",
        blocks: buildBlocks(amountDue),
    });

    if (!msgRes.ok) {
        console.warn(`  [fail] ${email} — ${msgRes.error}`);
    } else {
        console.log(`  [sent] ${email} (${slackId})`);
    }
}

const TEST_MODE = process.argv.includes("--test");
const NEON_SLACK_ID = "U07L45W79E1";

const [users, junePayments] = await Promise.all([
    getRecords("Claude Users", {
        fields: ["Email", "Slack ID", "Payments", "premium", "Monthly"],
    }),
    getRecords("Payments", {
        filterByFormula: `{Month} = "June 2026"`,
        fields: ["person"],
    }),
]);

// Build set of user record IDs who already have a June 2026 payment
const paidUserIds = new Set<string>(
    junePayments.flatMap((p) => {
        const persons = p.fields["person"];
        return Array.isArray(persons) ? (persons as string[]) : [];
    })
);

const unpaid = users.filter((u) => !paidUserIds.has(u.id));

if (unpaid.length === 0) {
    console.log("Everyone has a June 2026 payment — nothing to send.");
    process.exit(0);
}

if (TEST_MODE) {
    console.log(`[test mode] Would DM ${unpaid.length} user(s) — sending only to neon (${NEON_SLACK_ID}) as a preview.\n`);
} else {
    console.log(`Sending DMs to ${unpaid.length} user(s) with no June 2026 payment…\n`);
}

for (const user of unpaid) {
    const email = (user.fields["Email"] as string | undefined) ?? "(no email)";
    const slackId = user.fields["Slack ID"] as string | undefined;

    if (!slackId) {
        console.warn(`  [skip] ${email} — no Slack ID`);
        continue;
    }

    if (TEST_MODE && slackId !== NEON_SLACK_ID) {
        console.log(`  [skip] ${email} (${slackId}) — test mode`);
        continue;
    }

    const amountDue = user.fields["premium"] ? 40 : 8;

    try {
        await sendDm(slackId, email, amountDue);
    } catch (err) {
        console.error(`  [error] ${email}:`, err);
    }
}

console.log("\nDone.");
