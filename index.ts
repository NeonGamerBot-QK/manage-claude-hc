import { getHqTransactions, isAnthropicCharge, handleAnthropicCharge } from "./modules/hcb";
import { checkMonthlyPayments } from "./modules/billing";

console.log("I AM ON, I AM CLAUDEEE");

// Test mode restricts all real side effects (billing reminders/demotions, HCB charge
// handling) to a single email, so we can safely dry-run against production data.
const TEST_MODE = true;
const TEST_EMAIL = "neon@hackclub.com";

// Dry run mode runs against full production data (unlike TEST_MODE) but suppresses real
// side effects — logs what would happen instead.
//   DRY_RUN=true — suppresses everything (Slack DMs, Airtable writes, demotions, invoice emails)
//   DRY_RUN=2    — Airtable writes/demotions/invoice emails still run for real, only Slack DMs are logged instead of sent
const DRY_RUN = process.env.DRY_RUN === "true";
const SKIP_SLACK = DRY_RUN || process.env.DRY_RUN === "2";
if (DRY_RUN) console.log("[startup] DRY RUN MODE — no real side effects will be applied");
else if (SKIP_SLACK) console.log("[startup] DRY RUN MODE (2) — real Airtable/demotion actions, Slack DMs suppressed");

const POLL_INTERVAL_MS = 5 * 60 * 1000;   // poll HCB every 5 min
const DAILY_INTERVAL_MS = 60 * 60 * 1000; // billing check every hour (isBillingDay gates it, except in TEST_MODE)

// Track processed transaction IDs to avoid double-handling
const seenTxIds = new Set<string>();

async function pollHqTransactions(): Promise<void> {
    try {
        const transactions = await getHqTransactions();
        for (const tx of transactions) {
            if (seenTxIds.has(tx.id)) continue;
            seenTxIds.add(tx.id);

            if (isAnthropicCharge(tx)) {
                // HCB transactions don't expose the charging user's email, so we can't
                // scope this to TEST_EMAIL directly — just no-op the real handling.
                if (TEST_MODE) {
                    console.log(`[poll] TEST MODE — skipping handleAnthropicCharge for tx ${tx.id}`);
                    continue;
                }
                await handleAnthropicCharge(tx, DRY_RUN);
            }
        }
    } catch (err) {
        console.error("[poll] HCB transaction error:", err);
    }
}

async function runDailyChecks(): Promise<void> {
    try {
        const summary = await checkMonthlyPayments(TEST_MODE ? TEST_EMAIL : undefined, DRY_RUN, SKIP_SLACK);
        if (!summary) return;

        const paidEmails = summary.paid.flatMap((p) => p.claudeUserEmails);
        console.log(`[daily] ${summary.updatedCount} payment record(s) updated for ${summary.month}`);
        console.log(`[daily] Paid now (${paidEmails.length}): ${paidEmails.join(", ") || "none"}`);
        console.log(`[daily] Still missing payment (${summary.missing.length} payee(s))`);
    } catch (err) {
        console.error("[daily] Billing check error:", err);
    }
}

// Initial runs on startup
await pollHqTransactions();
await runDailyChecks();

setInterval(pollHqTransactions, POLL_INTERVAL_MS);
setInterval(runDailyChecks, DAILY_INTERVAL_MS);
