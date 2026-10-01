import type { MonthlyPaymentsSummary } from "./billing";
import { TEST_MODE, DRY_RUN, SKIP_SLACK } from "./config";

// Runtime status shared between index.ts's poll loops and the Slack app (slash command,
// app mentions, App Home) so Slack can report on what the bot is actually doing without
// re-running any side-effecting logic itself.
interface RuntimeStatus {
    startedAt: Date;
    lastPollAt?: Date;
    lastPollError?: string;
    seenTxCount: number;
    lastDailyCheckAt?: Date;
    lastDailyCheckError?: string;
    lastDailySummary?: MonthlyPaymentsSummary;
}

export const status: RuntimeStatus = {
    startedAt: new Date(),
    seenTxCount: 0,
};

export function describeStatus(): string {
    const lines = [
        `*manage-claude* — running since ${status.startedAt.toLocaleString()}`,
        `Mode: ${modeLabel()}`,
        `Last HCB poll: ${status.lastPollAt ? status.lastPollAt.toLocaleString() : "never"}${status.lastPollError ? ` (error: ${status.lastPollError})` : ""}`,
        `Transactions seen: ${status.seenTxCount}`,
        `Last billing check: ${status.lastDailyCheckAt ? status.lastDailyCheckAt.toLocaleString() : "never"}${status.lastDailyCheckError ? ` (error: ${status.lastDailyCheckError})` : ""}`,
    ];

    if (status.lastDailySummary) {
        const s = status.lastDailySummary;
        lines.push(`Last billing summary (${s.month}): ${s.paid.length} paid, ${s.missing.length} missing, ${s.updatedCount} record(s) updated`);
    }

    return lines.join("\n");
}

function modeLabel(): string {
    if (DRY_RUN) return "DRY RUN (no real side effects)";
    if (SKIP_SLACK) return "DRY RUN 2 (real writes, Slack DMs suppressed)";
    if (TEST_MODE) return "TEST MODE";
    return "live";
}
