// CLAUDE THANKS FOR MAKING JSON ENDPOINTS PLEASE DONT TOUCH ME
// I PROMISE IM TOUCHING YOU APPROPERLTY

import { sendSlackDm } from "./slack";
import { getRecord } from "./airtable";

// DM neon as a fallback whenever real demotion can't proceed (no Claude UUID on file,
// or the API call itself fails) — a human still needs to know to handle it manually.
const DEMOTION_REVIEW_SLACK_ID = "U07L45W79E1";

const CLAUDE_USERS_TABLE = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
const CLAUDE_ORG_ID = "ece0612f-fd50-4a39-a514-eb62dce7d217";

/**
 * Demotes a user to no-claude access by pulling their Claude seat via claude.ai's
 * (undocumented, HAR-reverse-engineered) admin members API — an unofficial endpoint that
 * could change or break without notice. Requires CLAUDE_COOKIE to be a live admin session
 * cookie, and the user's Claude Users record to have a "Claude UUID" (populated by
 * scripts/upsert-claude-uuids.ts). Falls back to DMing neon for manual handling if
 * either of those isn't available, rather than silently doing nothing.
 * Requires manual override by neon or sofia to restore.
 *
 * @returns true if the seat was actually pulled, false if it needs manual handling
 *          (in which case neon has already been DMed why).
 */
export async function demoteToNoClaude(userId: string): Promise<boolean> {
    const record = await getRecord(CLAUDE_USERS_TABLE, userId);
    const cuid = record.fields["Claude UUID"] as string | undefined;
    const email = (record.fields["Email"] as string | undefined) ?? userId;

    if (!cuid) {
        await sendSlackDm(
            DEMOTION_REVIEW_SLACK_ID,
            `[claude] ${email} needs to be demoted to no-claude access, but has no "Claude UUID" on file — handle manually (run scripts/upsert-claude-uuids.ts with a fresh HAR to backfill it).`
        );
        return false;
    }

    try {
        const res = await fetch(`https://claude.ai/api/organizations/${CLAUDE_ORG_ID}/members/${cuid}`, {
            method: "PUT",
            headers: {
                accept: "application/json",
                "content-type": "application/json",
                cookie: process.env.CLAUDE_COOKIE!,
            },
            body: JSON.stringify({ seat_tier: "unassigned" }),
        });

        if (!res.ok) {
            throw new Error(`${res.status} ${res.statusText}: ${await res.text().catch(() => "")}`);
        }

        console.log(`[claude] demoted ${email} to no-claude access`);
        return true;
    } catch (err) {
        console.error(`[claude] failed to demote ${email}:`, err);
        await sendSlackDm(
            DEMOTION_REVIEW_SLACK_ID,
            `[claude] Failed to auto-demote ${email} (Claude UUID ${cuid}) — handle manually. Error: ${err instanceof Error ? err.message : String(err)}`
        );
        return false;
    }
}

/**
 * Restores claude access for a user after manual review.
 * noop — wire up real access control here when ready.
 */
export async function restoreClaudeAccess(userId: string): Promise<void> {
    console.debug(`womp womp`)
    console.log(`[claude] noop: restoreClaudeAccess(${userId})`);
}
