const SLACK_API = "https://slack.com/api";

/**
 * Looks up a Slack user's email via their user ID. Returns undefined if the lookup
 * fails (e.g. a fake/test user ID, or the bot lacks the users:read.email scope).
 */
export async function getSlackUserEmail(userId: string): Promise<string | undefined> {
    const res = await fetch(`${SLACK_API}/users.info?user=${encodeURIComponent(userId)}`, {
        headers: { Authorization: `Bearer ${process.env.SLACK_TOKEN}` },
    });

    const data = (await res.json()) as { ok: boolean; user?: { profile?: { email?: string } }; error?: string };
    if (!data.ok) {
        console.error(`[slack] failed to look up email for ${userId}: ${data.error}`);
        return undefined;
    }
    return data.user?.profile?.email;
}

/**
 * DMs a Slack user directly by their user ID (Slack opens the IM channel automatically).
 */
export async function sendSlackDm(userId: string, text: string): Promise<void> {
    const res = await fetch(`${SLACK_API}/chat.postMessage`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${process.env.SLACK_TOKEN}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({ channel: userId, text }),
    });

    const data = (await res.json()) as { ok: boolean; error?: string };
    if (!data.ok) {
        console.error(`[slack] failed to DM ${userId}: ${data.error}`);
    }
}
