import { App, LogLevel, SocketModeReceiver } from "@slack/bolt";
import type { KnownBlock } from "@slack/types";
import { describeStatus } from "./status";
import { lookupSlackIdByEmail } from "./slack";
import { createPendingInvite } from "./invites";
import { getClaudeStats, getPaymentHistoryForSlackUser, getPaymentStatusForEmail, type PaymentHistoryEntry } from "./billing";
import { buildStatsBlocks } from "./statsView";
import { getRecords, deleteRecords } from "./airtable";
import { ADMIN_SLACK_ID } from "./config";

const CLAUDE_USERS_TABLE = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
const ORGS_TABLE = process.env.AIRTABLE_ORGS_TABLE ?? "Claude Paying Orgs";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// /hqc-add, /hqc-remove, and the Home tab's manual payment-check buttons all touch
// production billing data directly, so they're locked to this one admin's Slack ID.

const HISTORY_MONTHS_SHOWN = 6;
const HCB_TXN_LINK_BASE = "https://hcbscan.3kh0.net/txn/";

function describeEntry(entry: PaymentHistoryEntry): string {
    const txnLink = entry.txnId ? ` — <${HCB_TXN_LINK_BASE}${entry.txnId}|view on HCB>` : "";

    if (entry.paid) {
        const dateLabel = entry.paymentDate ? ` on ${entry.paymentDate}` : "";
        return `✅ *${entry.month}* — paid${dateLabel}${txnLink}`;
    }
    if (entry.demoted) return `🚫 *${entry.month}* — missing, access deactivated`;
    if (entry.lateTwo) return `🔴 *${entry.month}* — missing (second late notice sent)`;
    if (entry.lateOne) return `🟠 *${entry.month}* — missing (late notice sent)`;
    return `⚪ *${entry.month}* — missing, not yet flagged`;
}

async function buildPaymentHistoryBlocks(slackUserId: string): Promise<KnownBlock[]> {
    const histories = await getPaymentHistoryForSlackUser(slackUserId);
    if (!histories || histories.length === 0) {
        return [
            {
                type: "section",
                text: { type: "mrkdwn", text: "_No Claude billing linked to your Slack account — ask neon if you think this is wrong._" },
            },
        ];
    }

    return histories.flatMap((history, i): KnownBlock[] => {
        const entries = history.entries.slice(0, HISTORY_MONTHS_SHOWN);
        const section: KnownBlock = {
            type: "section",
            text: {
                type: "mrkdwn",
                text: `*Your Claude payment status* — ${history.payeeLabel} ($${history.amountDueMonthly}/mo)\n\n${entries.map(describeEntry).join("\n") || "_No payment records yet._"}`,
            },
        };
        return i === 0 ? [section] : [{ type: "divider" }, section];
    });
}

// Slack caps a Home view at 100 blocks; this leaves room for the payment history, status
// and admin header blocks above the per-user rows.
const MAX_ADMIN_USER_ROWS = 80;

/**
 * Builds the admin-only Home tab section: the "Add Claude user" button plus one row per
 * Claude Users record (not just the cached missing/paid payees), each with a "Check now"
 * button. Reads straight from Airtable so it's complete in TEST_MODE too, where the cached
 * daily summary only covers the test email's payee.
 */
async function buildAdminSectionBlocks(): Promise<KnownBlock[]> {
    const addUserBlock: KnownBlock = {
        type: "actions",
        elements: [
            {
                type: "button",
                text: { type: "plain_text", text: "➕ Add Claude user" },
                style: "primary",
                action_id: "admin_open_add_user",
            },
        ],
    };

    const [userRecords, orgRecords] = await Promise.all([
        getRecords(CLAUDE_USERS_TABLE, { fields: ["Email", "Claude Paying Orgs", "premium"] }),
        getRecords(ORGS_TABLE, { fields: ["Paid From"] }),
    ]);
    const orgLabelById = new Map(orgRecords.map((r) => [r.id, (r.fields["Paid From"] as string) ?? r.id]));

    const users = userRecords
        .filter((r) => r.fields["Email"])
        .map((r) => ({
            email: r.fields["Email"] as string,
            premium: Boolean(r.fields["premium"]),
            groups: ((r.fields["Claude Paying Orgs"] as string[] | undefined) ?? []).map((id) => orgLabelById.get(id) ?? id),
        }))
        .sort((a, b) => a.email.localeCompare(b.email));

    const modeNote = "*Admin: payment status* — \"Check now\" looks up one user's group on Airtable + HCB and DMs you the result. Read-only: changes and sends nothing else.";
    const header: KnownBlock = { type: "section", text: { type: "mrkdwn", text: modeNote } };

    if (users.length === 0) {
        return [{ type: "divider" }, addUserBlock, header, { type: "section", text: { type: "mrkdwn", text: "_No Claude users yet._" } }];
    }

    const rows: KnownBlock[] = users.slice(0, MAX_ADMIN_USER_ROWS).map((user) => ({
        type: "section",
        text: { type: "mrkdwn", text: `*${user.email}*${user.premium ? " ⭐ premium" : ""} — ${user.groups.join(", ") || "_no group yet (pending invite?)_"}` },
        accessory: {
            type: "button",
            text: { type: "plain_text", text: "Check now" },
            action_id: "admin_check_payee",
            value: user.email,
        },
    }));

    const overflow: KnownBlock[] =
        users.length > MAX_ADMIN_USER_ROWS
            ? [{ type: "context", elements: [{ type: "mrkdwn", text: `_…and ${users.length - MAX_ADMIN_USER_ROWS} more not shown (Slack's block limit)._` }] }]
            : [];

    return [{ type: "divider" }, addUserBlock, header, ...rows, ...overflow];
}

export async function publishHomeView(client: typeof slackClient, userId: string): Promise<void> {
    const paymentBlocks = await buildPaymentHistoryBlocks(userId);
    const adminBlocks = isAdmin(userId) ? await buildAdminSectionBlocks() : [];

    await client.views.publish({
        user_id: userId,
        view: {
            type: "home",
            blocks: [
                ...paymentBlocks,
                {
                    type: "actions",
                    elements: [{ type: "button", text: { type: "plain_text", text: "📊 Claude funding & stats" }, action_id: "open_stats" }],
                },
                { type: "divider" },
                { type: "section", text: { type: "mrkdwn", text: describeStatus() } },
                ...adminBlocks,
            ],
        },
    });
}

/**
 * Swaps the user's Home tab for the public stats page (Home tabs can't link to another page, so
 * "navigating" is just publishing a different view; opening Home again restores the main one).
 */
async function publishStatsView(client: typeof slackClient, userId: string): Promise<void> {
    let blocks: KnownBlock[];
    try {
        blocks = buildStatsBlocks(await getClaudeStats());
    } catch (err) {
        console.error("[slack] failed to build stats page:", err);
        blocks = [
            { type: "section", text: { type: "mrkdwn", text: "⚠️ Couldn't load the stats right now — try again in a minute." } },
            { type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "← Back to home" }, action_id: "close_stats" }] },
        ];
    }
    await client.views.publish({ user_id: userId, view: { type: "home", blocks } });
}

// Socket Mode opens an outbound websocket to Slack instead of running an HTTP server, so
// there's no webhook URL to expose — only a bot token (SLACK_TOKEN, xoxb-...) and an
// app-level token (SLACK_APP_TOKEN, xapp-..., needs the connections:write scope).
const slackLogLevel = (process.env.SLACK_LOG_LEVEL as LogLevel | undefined) ?? LogLevel.INFO;

// socket-mode 3.x watches the connection's health through undici-internal events (pong/ping
// frames published on diagnostics channels) that Bun's WebSocket never emits. Left at the default
// 5s/30s it concludes a healthy socket is dead and reconnects over and over ("A pong wasn't
// received"). So the watchdog timeouts are effectively disabled here; Slack still ends each
// connection itself every so often and the client auto-reconnects.
const HEARTBEAT_WATCHDOG_DISABLED_MS = 2 * 60 * 60 * 1000;

const receiver = new SocketModeReceiver({
    appToken: process.env.SLACK_APP_TOKEN!,
    logLevel: slackLogLevel,
    clientPingTimeout: HEARTBEAT_WATCHDOG_DISABLED_MS,
    serverPingTimeout: HEARTBEAT_WATCHDOG_DISABLED_MS,
});

export const app = new App({
    token: process.env.SLACK_TOKEN,
    receiver,
    // Set SLACK_LOG_LEVEL=debug to see why Slack closes the socket (the disconnect reason
    // is only logged at debug level). Defaults to bolt's usual INFO.
    logLevel: slackLogLevel,
});

// Other modules (e.g. modules/slack.ts) talk to Slack's Web API through this client
// instead of raw fetch, so every call is authenticated the same way as the app itself.
export const slackClient = app.client;

app.command("/claude-status", async ({ ack, respond }) => {
    await ack();
    await respond({ text: describeStatus() });
});

app.event("app_mention", async ({ say }) => {
    await say(describeStatus());
});

app.event("app_home_opened", async ({ event, client }) => {
    try {
        await publishHomeView(client, event.user);
    } catch (err) {
        console.error("[slack] failed to publish App Home view:", err);
    }
});

// Stats are aggregate-only and open to everyone, so these two actions deliberately skip isAdmin.
app.action("open_stats", async ({ ack, body, client }) => {
    await ack();
    await publishStatsView(client, body.user.id);
});

app.action("close_stats", async ({ ack, body, client }) => {
    await ack();
    try {
        await publishHomeView(client, body.user.id);
    } catch (err) {
        console.error("[slack] failed to restore Home view:", err);
    }
});

// Read-only on purpose: this must never write to Airtable, DM a payee, or advance the
// late/deactivation steps — the real escalation only happens in the scheduled billing check.
app.action("admin_check_payee", async ({ ack, body, client, action }) => {
    await ack();
    if (!isAdmin(body.user.id) || action.type !== "button") return;

    const email = action.value;
    if (!email) return;

    try {
        const statuses = await getPaymentStatusForEmail(email);
        const text =
            statuses.length === 0
                ? `*${email}* isn't in a payment group yet (pending invite?) — nothing to check.`
                : `*${email}* — status only, nothing was changed or sent:\n${statuses
                      .map((status) => `• *${status.label}* ($${status.amountDueMonthly}/mo, ${status.month}): ${status.summary}`)
                      .join("\n")}`;
        await client.chat.postMessage({ channel: body.user.id, text });
    } catch (err) {
        console.error("[slack] payment status check failed:", err);
        await client.chat.postMessage({
            channel: body.user.id,
            text: `⚠️ Check failed for ${email}: ${err instanceof Error ? err.message : String(err)}`,
        });
    }
});

function isAdmin(slackUserId: string): boolean {
    return slackUserId === ADMIN_SLACK_ID;
}

async function denyNonAdmin(channelId: string, userId: string): Promise<void> {
    await slackClient.chat.postEphemeral({
        channel: channelId,
        user: userId,
        text: "Sorry, this command is restricted to the admin.",
    });
}

/**
 * Opens the "Add Claude user" modal. Shared by the /hqc-add command and the Home tab button.
 *
 * @param client - Slack Web API client to open the view with.
 * @param triggerId - Fresh trigger_id from the command/button interaction (expires after ~3s).
 * @returns false if no Claude Paying Org exists yet (nothing to pick from), true if the modal opened.
 */
async function openAddUserModal(client: typeof slackClient, triggerId: string): Promise<boolean> {
    const orgRecords = await getRecords(ORGS_TABLE, { fields: ["Paid From"] });
    const orgOptions = orgRecords
        .map((r) => ({ text: { type: "plain_text" as const, text: (r.fields["Paid From"] as string) ?? r.id }, value: r.id }))
        .sort((a, b) => a.text.text.localeCompare(b.text.text));

    if (orgOptions.length === 0) return false;

    await client.views.open({
        trigger_id: triggerId,
        view: {
            type: "modal",
            callback_id: "hqc_add_submit",
            title: { type: "plain_text", text: "Add Claude user" },
            submit: { type: "plain_text", text: "Add" },
            close: { type: "plain_text", text: "Cancel" },
            blocks: [
                {
                    type: "input",
                    block_id: "email",
                    label: { type: "plain_text", text: "Email" },
                    element: { type: "plain_text_input", action_id: "value", placeholder: { type: "plain_text", text: "person@hackclub.com" } },
                },
                {
                    type: "input",
                    block_id: "slack_id",
                    optional: true,
                    label: { type: "plain_text", text: "Slack ID (optional)" },
                    element: { type: "plain_text_input", action_id: "value", placeholder: { type: "plain_text", text: "U0123ABC456" } },
                },
                {
                    type: "input",
                    block_id: "org",
                    label: { type: "plain_text", text: "Group (Claude Paying Org)" },
                    element: { type: "static_select", action_id: "value", options: orgOptions },
                },
                {
                    type: "input",
                    block_id: "premium",
                    optional: true,
                    label: { type: "plain_text", text: "Premium seat?" },
                    element: {
                        type: "checkboxes",
                        action_id: "value",
                        options: [{ text: { type: "plain_text", text: "Premium ($40/mo instead of $8/mo)" }, value: "premium" }],
                    },
                },
            ],
        },
    });
    return true;
}

app.command("/hqc-add", async ({ ack, body, client }) => {
    await ack();
    if (!isAdmin(body.user_id)) {
        await denyNonAdmin(body.channel_id, body.user_id);
        return;
    }

    const opened = await openAddUserModal(client, body.trigger_id);
    if (!opened) {
        await slackClient.chat.postEphemeral({
            channel: body.channel_id,
            user: body.user_id,
            text: `No "${ORGS_TABLE}" records exist yet — create one in Airtable first.`,
        });
    }
});

app.action("admin_open_add_user", async ({ ack, body, client }) => {
    await ack();
    if (!isAdmin(body.user.id)) return;

    try {
        const opened = await openAddUserModal(client, (body as { trigger_id: string }).trigger_id);
        if (!opened) {
            // No channel context on the Home tab, so DM the admin instead of an ephemeral.
            await client.chat.postMessage({
                channel: body.user.id,
                text: `No "${ORGS_TABLE}" records exist yet — create one in Airtable first.`,
            });
        }
    } catch (err) {
        console.error("[slack] failed to open add-user modal from Home tab:", err);
    }
});

app.view("hqc_add_submit", async ({ ack, view, body, client }) => {
    // Submissions DM arbitrary Slack users, so re-check admin here, not just when the modal opens.
    if (!isAdmin(body.user.id)) {
        await ack();
        return;
    }

    const values = view.state.values;
    const email = (values.email?.value?.value ?? "").trim().toLowerCase();
    const typedSlackId = values.slack_id?.value?.value?.trim() || undefined;
    const orgOption = values.org?.value?.selected_option;
    const premium = (values.premium?.value?.selected_options?.length ?? 0) > 0;

    if (!EMAIL_PATTERN.test(email)) {
        await ack({ response_action: "errors", errors: { email: "Enter a valid email address" } });
        return;
    }
    if (!orgOption) {
        await ack({ response_action: "errors", errors: { org: "Pick a group" } });
        return;
    }

    await ack();

    const existing = await getRecords(CLAUDE_USERS_TABLE, {
        filterByFormula: `LOWER({Email}) = "${email}"`,
    });
    if (existing.length > 0) {
        await client.chat.postMessage({ channel: body.user.id, text: `⚠️ ${email} already has a "${CLAUDE_USERS_TABLE}" record — no changes made.` });
        return;
    }

    // Fall back to a Slack lookup by email so the Slack ID field doesn't need to be typed by hand.
    const slackId = typedSlackId ?? (await lookupSlackIdByEmail(email));

    try {
        const invite = await createPendingInvite({
            email,
            slackId,
            orgId: orgOption.value,
            orgLabel: orgOption.text.text,
            premium,
        });
        const dmNote = slackId
            ? `Payment link ($${invite.amountUsd}, PAY-${invite.paymentCode}) DM'd to <@${slackId}>.`
            : `No Slack account found for that email — I DM'd you the payment link to forward instead.`;
        await client.chat.postMessage({
            channel: body.user.id,
            text: `⏳ Invite pending for ${email} in "${orgOption.text.text}"${premium ? " (premium)" : ""}. ${dmNote} I'll DM you to create their Claude account once they've paid.`,
        });
    } catch (err) {
        console.error("[slack] failed to create pending invite:", err);
        await client.chat.postMessage({
            channel: body.user.id,
            text: `⚠️ Couldn't create the invite for ${email}: ${err instanceof Error ? err.message : String(err)}`,
        });
    }
});

app.command("/hqc-remove", async ({ ack, body, client }) => {
    await ack();
    if (!isAdmin(body.user_id)) {
        await denyNonAdmin(body.channel_id, body.user_id);
        return;
    }

    await client.views.open({
        trigger_id: body.trigger_id,
        view: {
            type: "modal",
            callback_id: "hqc_remove_submit",
            title: { type: "plain_text", text: "Remove Claude user" },
            submit: { type: "plain_text", text: "Remove" },
            close: { type: "plain_text", text: "Cancel" },
            blocks: [
                {
                    type: "input",
                    block_id: "email",
                    label: { type: "plain_text", text: "Email" },
                    element: { type: "plain_text_input", action_id: "value", placeholder: { type: "plain_text", text: "person@hackclub.com" } },
                },
            ],
        },
    });
});

app.view("hqc_remove_submit", async ({ ack, view, body, client }) => {
    // Deleting users, so re-check admin here, not just when the modal opens.
    if (!isAdmin(body.user.id)) {
        await ack();
        return;
    }

    const email = (view.state.values.email?.value?.value ?? "").trim().toLowerCase();

    if (!EMAIL_PATTERN.test(email)) {
        await ack({ response_action: "errors", errors: { email: "Enter a valid email address" } });
        return;
    }

    const existing = await getRecords(CLAUDE_USERS_TABLE, {
        filterByFormula: `LOWER({Email}) = "${email}"`,
    });
    if (existing.length === 0) {
        await ack({ response_action: "errors", errors: { email: `No "${CLAUDE_USERS_TABLE}" record found for this email` } });
        return;
    }

    await ack();
    await deleteRecords(CLAUDE_USERS_TABLE, existing.map((r) => r.id));
    await client.chat.postMessage({ channel: body.user.id, text: `🗑️ Removed ${existing.length} "${CLAUDE_USERS_TABLE}" record(s) for ${email}.` });
});

export async function startSlackApp(): Promise<void> {
    await app.start();
    console.log("[slack] app connected via Socket Mode");
}
