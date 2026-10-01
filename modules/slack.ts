import { slackClient } from "./slackApp";
import { TEST_MODE, ADMIN_SLACK_ID, SKIP_SLACK } from "./config";

/**
 * Looks up a Slack user's email via their user ID. Returns undefined if the lookup
 * fails (e.g. a fake/test user ID, or the bot lacks the users:read.email scope).
 */
export async function getSlackUserEmail(userId: string): Promise<string | undefined> {
    try {
        const res = await slackClient.users.info({ user: userId });
        return res.user?.profile?.email;
    } catch (err) {
        console.error(`[slack] failed to look up email for ${userId}:`, err);
        return undefined;
    }
}

/**
 * Finds a Slack user's ID from their email (needs the users:read.email scope).
 * Returns undefined only when no workspace member has that email; any other Slack
 * API failure (e.g. missing_scope) is thrown so callers can tell "not found" from "broken".
 */
export async function findSlackIdByEmail(email: string): Promise<string | undefined> {
    try {
        const res = await slackClient.users.lookupByEmail({ email });
        return res.user?.id;
    } catch (err) {
        if ((err as { data?: { error?: string } }).data?.error === "users_not_found") return undefined;
        throw err;
    }
}

/** Same as findSlackIdByEmail, but logs and returns undefined on any failure (for best-effort autofill). */
export async function lookupSlackIdByEmail(email: string): Promise<string | undefined> {
    try {
        return await findSlackIdByEmail(email);
    } catch (err) {
        console.error(`[slack] failed to look up Slack ID for ${email}:`, err);
        return undefined;
    }
}

/**
 * Invites a user to a channel. Best-effort: never throws, returns a short human-readable
 * outcome so callers can report it. Like DMs, it's skipped in TEST_MODE for anyone who
 * isn't the admin or on the test allowlist, since it's visible to the whole channel.
 * Needs the bot to be in the channel, plus channels:manage (public) / groups:write (private).
 */
export async function inviteToChannel(userId: string, channelId: string): Promise<{ ok: boolean; detail: string }> {
    if (SKIP_SLACK) return { ok: false, detail: "skipped (dry run)" };
    if (TEST_MODE && userId !== ADMIN_SLACK_ID && !TEST_MODE_DM_ALLOWLIST.has(userId)) {
        return { ok: false, detail: "skipped (test mode)" };
    }

    try {
        await slackClient.conversations.invite({ channel: channelId, users: userId });
        return { ok: true, detail: "invited" };
    } catch (err) {
        const code = (err as { data?: { error?: string } }).data?.error ?? String(err);
        if (code === "already_in_channel") return { ok: true, detail: "already in the channel" };
        console.error(`[slack] failed to invite ${userId} to ${channelId}:`, err);
        return { ok: false, detail: code };
    }
}

// Slack IDs that still get their real DMs while TEST_MODE is on (everyone else is redirected).
const TEST_MODE_DM_ALLOWLIST = new Set(["U07GLQY6UN4"]);

/**
 * DMs a Slack user directly by their user ID (Slack opens the IM channel automatically).
 * In TEST_MODE, every DM is redirected to the admin instead of the real recipient, so
 * admin-only tooling (e.g. the Home tab's manual payment-check buttons) can be run
 * against any real payee without actually messaging that person.
 */
export async function sendSlackDm(userId: string, text: string): Promise<void> {
    // DRY_RUN=2 / DRY_RUN=true: log instead of sending, no matter which feature is calling.
    if (SKIP_SLACK) {
        console.log(`[slack] DRY RUN — would DM ${userId}:\n${text}`);
        return;
    }

    const redirected = TEST_MODE && userId !== ADMIN_SLACK_ID && !TEST_MODE_DM_ALLOWLIST.has(userId);
    const targetId = redirected ? ADMIN_SLACK_ID : userId;
    const finalText = redirected ? `_[test mode — would have gone to <@${userId}>]_\n${text}` : text;

    try {
        await slackClient.chat.postMessage({ channel: targetId, text: finalText });
    } catch (err) {
        console.error(`[slack] failed to DM ${targetId}:`, err);
    }
}
