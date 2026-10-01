/**
 * Tracks when the billing cycle last ran, in a gitignored billing-state.json at the project
 * root: { "lastBillingRunAt": "<ISO timestamp>" }. The bot checks it to run billing once a
 * week without needing a run at startup, and so a restart never re-runs or skips a cycle.
 */
import { BILLING_INTERVAL_MS } from "./config";

const STATE_PATH = new URL("../billing-state.json", import.meta.url).pathname;

/** Reads the last-run time, or undefined if the file is missing or unreadable. */
async function readLastBillingRun(): Promise<Date | undefined> {
    const file = Bun.file(STATE_PATH);
    if (!(await file.exists())) return undefined;

    try {
        const { lastBillingRunAt } = (await file.json()) as { lastBillingRunAt?: string };
        const parsed = lastBillingRunAt ? new Date(lastBillingRunAt) : undefined;
        return parsed && !Number.isNaN(parsed.getTime()) ? parsed : undefined;
    } catch (err) {
        console.error("[billing] billing-state.json is not valid JSON:", err);
        return undefined;
    }
}

/** Records that the billing cycle is running as of `when`. */
export async function recordBillingRun(when: Date = new Date()): Promise<void> {
    await Bun.write(STATE_PATH, JSON.stringify({ lastBillingRunAt: when.toISOString() }, null, 2) + "\n");
}

/**
 * Creates billing-state.json if it's missing or unreadable, starting the weekly clock from now
 * (so a fresh install doesn't fire a billing cycle immediately). Call once at startup.
 */
export async function ensureBillingStateFile(): Promise<void> {
    if (await readLastBillingRun()) return;

    await recordBillingRun();
    console.log(`[billing] no valid billing-state.json — created it; first weekly billing run is due in ${BILLING_INTERVAL_MS / 86_400_000} days`);
}

/** True once at least a full billing interval has passed since the last recorded run. */
export async function isBillingRunDue(now: Date = new Date()): Promise<boolean> {
    const lastRun = await readLastBillingRun();
    if (!lastRun) return false; // ensureBillingStateFile() should have created it; don't guess
    return now.getTime() - lastRun.getTime() >= BILLING_INTERVAL_MS;
}
