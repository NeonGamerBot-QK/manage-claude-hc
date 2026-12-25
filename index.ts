import {
  getHqTransactions,
  isAnthropicCharge,
  handleAnthropicCharge,
} from "./modules/hcb";
import {
  checkMonthlyPayments,
  recordDetectedPayments,
  recordLongTermPayments,
} from "./modules/billing";
import { checkPendingInvites, describeInvite } from "./modules/invites";
import {
  ensureBillingStateFile,
  isBillingRunDue,
  recordBillingRun,
} from "./modules/billingSchedule";
import { startSlackApp } from "./modules/slackApp";
import { status } from "./modules/status";
import {
  createAutopayStoreFromEnv,
  createDefaultDeps,
  runAutopayCycle,
} from "./modules/autopay";
import {
  TEST_MODE,
  TEST_EMAIL,
  DRY_RUN,
  SKIP_SLACK,
  DISABLE_BILLING,
  POLL_INTERVAL_MS,
  BILLING_CHECK_INTERVAL_MS,
} from "./modules/config";

console.log("I AM ON, I AM CLAUDEEE");

if (DRY_RUN)
  console.log("[startup] DRY RUN MODE — no real side effects will be applied");
else if (SKIP_SLACK)
  console.log(
    "[startup] DRY RUN MODE (2) — real Airtable/demotion actions, Slack DMs suppressed",
  );

if (DISABLE_BILLING)
  console.log(
    "[startup] DISABLE_BILLING is set — no scheduled billing runs or auto-pay pulls",
  );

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
          console.log(
            `[poll] TEST MODE — skipping handleAnthropicCharge for tx ${tx.id}`,
          );
          continue;
        }
        await handleAnthropicCharge(tx, DRY_RUN);
      }
    }
    status.lastPollAt = new Date();
    status.seenTxCount = seenTxIds.size;
    status.lastPollError = undefined;
  } catch (err) {
    console.error("[poll] HCB transaction error:", err);
    status.lastPollError = err instanceof Error ? err.message : String(err);
  }
}

async function pollPendingInvites(): Promise<void> {
  // Activate long-term plans first, so the months they cover are recorded in the same pass.
  try {
    if (!TEST_MODE) await recordLongTermPayments(DRY_RUN);
  } catch (err) {
    console.error("[long-term] payment detection error:", err);
  }

  // Regular (non-invite) users: record payments as they land, so nobody waits on the weekly run.
  try {
    if (!TEST_MODE) {
      const recorded = await recordDetectedPayments(DRY_RUN);
      if (recorded.length > 0)
        console.log(
          `[invites] Recorded payment for ${recorded.length} existing payee(s): ${recorded.join(", ")}`,
        );
    }
  } catch (err) {
    console.error("[invites] payment detection error:", err);
  }

  try {
    const { waiting, paid } = await checkPendingInvites(DRY_RUN);
    if (waiting.length + paid.length === 0) return;

    console.log(
      `[invites] Pending users (${waiting.length + paid.length}): ${waiting.length} waiting on payment, ${paid.length} paid this check`,
    );
    for (const invite of waiting)
      console.log(`[invites]   waiting: ${describeInvite(invite)}`);
    for (const invite of paid)
      console.log(`[invites]   paid: ${describeInvite(invite)}`);
  } catch (err) {
    console.error("[invites] pending invite check error:", err);
  }
}

async function runDailyChecks(): Promise<void> {
  try {
    const summary = await checkMonthlyPayments(
      TEST_MODE ? TEST_EMAIL : undefined,
      DRY_RUN,
      SKIP_SLACK,
    );
    status.lastDailyCheckAt = new Date();
    status.lastDailyCheckError = undefined;
    if (!summary) return;
    status.lastDailySummary = summary;

    const paidEmails = summary.paid.flatMap((p) => p.claudeUserEmails);
    console.log(
      `[daily] ${summary.updatedCount} payment record(s) updated for ${summary.month}`,
    );
    console.log(
      `[daily] Paid now (${paidEmails.length}): ${paidEmails.join(", ") || "none"}`,
    );
    console.log(
      `[daily] Still missing payment (${summary.missing.length} payee(s))`,
    );
  } catch (err) {
    console.error("[daily] Billing check error:", err);
    status.lastDailyCheckError =
      err instanceof Error ? err.message : String(err);
  }
}

/**
 * Runs the billing cycle if a week has passed since the last one (tracked in billing-state.json).
 * The run is recorded *before* it starts: billing escalates one late step per run, so a crash or
 * restart mid-run must not cause an immediate second run that skips ahead a step. A dry run never
 * touches the file, so previewing doesn't use up the week.
 */
async function runBillingIfDue(): Promise<void> {
  if (DISABLE_BILLING) return;
  if (!(await isBillingRunDue())) return;

  if (!DRY_RUN) await recordBillingRun();
  await runDailyChecks();
}

/** Pulls each opted-in member's seat price from their own HCB org (see modules/autopay.ts). */
const autopayStore = createAutopayStoreFromEnv();
const autopayDeps = autopayStore
  ? await createDefaultDeps(autopayStore)
  : undefined;
async function runAutopay(): Promise<void> {
  if (DISABLE_BILLING || !autopayDeps) return;
  try {
    await runAutopayCycle(autopayDeps, DRY_RUN);
  } catch (err) {
    console.error("[autopay] cycle error:", err);
  }
}

// Slack app connects first — modules/slack.ts routes DMs and lookups through its client,
// so anything triggered by the initial runs below needs the connection already up.
await startSlackApp();

// Initial runs on startup
await pollHqTransactions();
await ensureBillingStateFile();
// Billing is NOT run at startup — it runs once a week via runBillingIfDue. The one exception is a
// dry run, which previews a cycle immediately (it never writes the state file).
if (DRY_RUN && !DISABLE_BILLING) await runDailyChecks();
await pollPendingInvites();

setInterval(pollHqTransactions, POLL_INTERVAL_MS);
setInterval(pollPendingInvites, POLL_INTERVAL_MS);
setInterval(runBillingIfDue, BILLING_CHECK_INTERVAL_MS);
// Auto-pay runs often (it only acts when a pull is due or a pending transfer needs checking) so a
// declined transfer is noticed promptly; retries are spaced by AUTOPAY_RETRY_GAP_MS regardless.
await runAutopay();
setInterval(runAutopay, BILLING_CHECK_INTERVAL_MS);
