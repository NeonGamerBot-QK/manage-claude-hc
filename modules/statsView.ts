import type { KnownBlock } from "@slack/types";
import type { ClaudeStats } from "./billing";

const BAR_WIDTH = 20;

/** Renders a text progress bar like `████████░░░░ 40%`; the fill is clamped to 0–100%. */
function buildProgressBar(done: number, total: number): string {
    const fraction = total > 0 ? Math.min(Math.max(done / total, 0), 1) : 0;
    const filled = Math.round(fraction * BAR_WIDTH);
    return `${"█".repeat(filled)}${"░".repeat(BAR_WIDTH - filled)} ${Math.round(fraction * 100)}%`;
}

function formatUsd(amount: number): string {
    return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function describeHcbFunding(stats: ClaudeStats): string {
    if (stats.hcbBalanceUsd === undefined) return "_HCB balance unavailable right now._";

    const gap = stats.hcbBalanceUsd - stats.expectedUsd;
    const verdict = gap >= 0 ? `✅ ${formatUsd(gap)} more than needed` : `⚠️ ${formatUsd(-gap)} short`;
    return `*${formatUsd(stats.hcbBalanceUsd)}* in HCB vs *${formatUsd(stats.expectedUsd)}* needed to cover every seat this month\n\`${buildProgressBar(stats.hcbBalanceUsd, stats.expectedUsd)}\`\n${verdict}`;
}

function section(text: string): KnownBlock {
    return { type: "section", text: { type: "mrkdwn", text } };
}

/**
 * Builds the public Claude stats page. Only aggregate numbers — no emails, names or
 * per-group details — because anyone in the workspace can open it.
 */
export function buildStatsBlocks(stats: ClaudeStats): KnownBlock[] {
    const unpaidGroups = stats.groupsTotal - stats.groupsPaid;
    const late = stats.unpaidLateOne + stats.unpaidLateTwo;

    return [
        { type: "header", text: { type: "plain_text", text: `📊 Claude funding — ${stats.month}` } },
        section(`*Who has paid*\n*${stats.seatsPaid}* of *${stats.seatsTotal}* people on Claude have paid\n\`${buildProgressBar(stats.seatsPaid, stats.seatsTotal)}\`\n_${stats.groupsPaid} of ${stats.groupsTotal} groups paid_`),
        { type: "divider" },
        section(`*HCB vs what we need*\n${describeHcbFunding(stats)}`),
        section(`*Collected this month*\n*${formatUsd(stats.collectedUsd)}* of *${formatUsd(stats.expectedUsd)}*\n\`${buildProgressBar(stats.collectedUsd, stats.expectedUsd)}\``),
        { type: "divider" },
        section(
            [
                "*More numbers*",
                `• Seats: ${stats.standardSeats} standard, ${stats.premiumSeats} premium ⭐`,
                `• Groups still unpaid: ${unpaidGroups} (${stats.unpaidNotFlagged} not flagged yet, ${late} with late notices, ${stats.deactivated} deactivated)`,
                `• Invites waiting on payment: ${stats.pendingInvites}`,
                `• Anthropic charged so far this month: ${stats.anthropicChargedUsd === undefined ? "_unavailable_" : formatUsd(stats.anthropicChargedUsd)}`,
            ].join("\n")
        ),
        { type: "context", elements: [{ type: "mrkdwn", text: `Updated ${stats.generatedAt.toLocaleString()} · refreshes at most once a minute` }] },
        { type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "← Back to home" }, action_id: "close_stats" }] },
    ];
}
