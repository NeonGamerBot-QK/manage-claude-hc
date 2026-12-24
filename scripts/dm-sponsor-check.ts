/**
 * DMs every active Claude User whose email does NOT end in @hackclub.com and who was added more
 * than 15 days ago, asking them to DM neon with their HQ sponsor. Routine maintenance: anyone
 * without an HQ sponsor gets removed from Claude and #hq-claude, even if December is paid.
 * Deactivated users and users without a Slack ID are skipped.
 *
 * Modes:
 *   (default)  test: redirects every DM to neon@hackclub.com so the message can be previewed
 *   --live     actually sends to the real recipients
 *   --dry      sends nothing, just prints who would get the DM
 *
 * Read-only on Airtable. Requires AIRTABLE_API_KEY, AIRTABLE_BASE, SLACK_TOKEN, SLACK_APP_TOKEN.
 */
import { getRecords } from "../modules/airtable";
import { slackClient } from "../modules/slackApp";
import { ADMIN_SLACK_ID } from "../modules/config";
import { buildSponsorCheckMessage, shouldSendSponsorCheck } from "../modules/sponsorCheck";

const CLAUDE_USERS_TABLE = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
const DRY_RUN = process.argv.includes("--dry");
const TEST_MODE = !process.argv.includes("--live");
// Slack allows roughly one message per second per method; stay just under it.
const DELAY_BETWEEN_DMS_MS = 1100;

const rows = await getRecords(CLAUDE_USERS_TABLE);
const recipients = rows
    .map((row) => ({
        email: String(row.fields["Email"] ?? "").trim(),
        slackId: row.fields["Slack ID"] as string | undefined,
        deactivated: Boolean(row.fields["account deactivated"]),
        createdTime: (row as unknown as { _rawJson: { createdTime: string } })._rawJson.createdTime,
    }))
    .filter((candidate) => shouldSendSponsorCheck(candidate));

const message = buildSponsorCheckMessage();
console.log(
    DRY_RUN
        ? `[dry run] ${recipients.length} recipient(s); nothing will be sent.\n`
        : TEST_MODE
          ? `[test mode] ${recipients.length} DM(s), all redirected to neon. Pass --live to send for real.\n`
          : `Sending ${recipients.length} live DM(s)…\n`
);
console.log(`Message:\n${message}\n`);

for (const recipient of recipients) {
    if (DRY_RUN) {
        console.log(`[would send] ${recipient.email} (${recipient.slackId})`);
        continue;
    }
    try {
        const channel = TEST_MODE ? ADMIN_SLACK_ID : recipient.slackId!;
        const text = TEST_MODE ? `_[test mode — would have gone to <@${recipient.slackId}> (${recipient.email})]_\n${message}` : message;
        await slackClient.chat.postMessage({ channel, text });
        console.log(`[sent] ${recipient.email} (${recipient.slackId})`);
    } catch (err) {
        console.error(`[error] ${recipient.email}:`, err);
    }
    await new Promise((resolve) => setTimeout(resolve, DELAY_BETWEEN_DMS_MS));
}

console.log("Done.");
process.exit(0);
