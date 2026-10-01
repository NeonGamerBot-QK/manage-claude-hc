/**
 * Backfills the "Slack ID" field on Claude Users records that don't have one, by looking
 * each record's email up in Slack (users.lookupByEmail).
 *
 * Dry run by default — prints what it would write. Pass --apply to actually update Airtable.
 *   bun --env-file=.env scripts/fill-slack-ids.ts [--apply]
 */
import { getRecords, updateRecords } from "../modules/airtable";
import { findSlackIdByEmail } from "../modules/slack";

const CLAUDE_USERS_TABLE = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
const AIRTABLE_BATCH_SIZE = 10; // Airtable's max records per update request
const apply = process.argv.includes("--apply");

interface SlackIdUpdate {
    id: string;
    fields: { "Slack ID": string };
}

async function fillSlackIds(): Promise<void> {
    const records = await getRecords(CLAUDE_USERS_TABLE, { fields: ["Email", "Slack ID"] });
    const missing = records.filter((r) => r.fields["Email"] && !r.fields["Slack ID"]);
    console.log(`${missing.length} of ${records.length} records have no Slack ID.`);

    const updates: SlackIdUpdate[] = [];
    const notFound: string[] = [];

    // Sequential on purpose: users.lookupByEmail is rate limited (Tier 3), and the
    // SDK retries on 429, so a plain loop is the simplest safe option.
    for (const record of missing) {
        const email = (record.fields["Email"] as string).trim().toLowerCase();
        const slackId = await findSlackIdByEmail(email);
        if (slackId) {
            updates.push({ id: record.id, fields: { "Slack ID": slackId } });
            console.log(`  ${email} -> ${slackId}`);
        } else {
            notFound.push(email);
        }
    }

    console.log(`\nFound ${updates.length}, not found in Slack: ${notFound.length}`);
    if (notFound.length > 0) console.log(`  ${notFound.join("\n  ")}`);

    if (!apply) {
        console.log("\nDry run — re-run with --apply to write these to Airtable.");
        return;
    }

    for (let start = 0; start < updates.length; start += AIRTABLE_BATCH_SIZE) {
        await updateRecords(CLAUDE_USERS_TABLE, updates.slice(start, start + AIRTABLE_BATCH_SIZE));
    }
    console.log(`\nUpdated ${updates.length} record(s).`);
}

try {
    await fillSlackIds();
} catch (err) {
    console.error("Failed to fill Slack IDs:", err);
    process.exit(1);
}
