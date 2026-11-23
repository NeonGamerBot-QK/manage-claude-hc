/**
 * Reactivates a deactivated Claude User by Slack ID: unchecks "account deactivated", then asks for
 * the HCB transaction that proves they paid and backfills it onto their Payments record.
 *
 * The record that gets backfilled is the one deactivation left behind (unpaid + Demoted); if the
 * user has none, a fresh record for the current month is created. Demoted is cleared on it so the
 * Slack Home tab stops showing "access deactivated".
 *
 * This does NOT restore their Claude seat — that part is still manual.
 *
 * Usage: bun scripts/reactivate.ts <slack-id>
 */
import { confirm } from "@inquirer/prompts";
import { getRecords, getRecord, createRecords, updateRecords } from "../modules/airtable";
import { generatePaymentCode, fetchExistingCodes } from "../modules/paymentCodes";
import { promptForPaymentProof } from "../modules/hcb";
import { currentMonthLabel } from "../modules/billing";

const CLAUDE_USERS_TABLE = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
const PAYMENTS_TABLE = process.env.AIRTABLE_PAYMENTS_TABLE ?? "Payments";
const PAYMENT_CODE_FIELD = "payment-id-confirmation";
const SLACK_ID_PATTERN = /^[UW][A-Z0-9]+$/;

/** "September 2026" -> a timestamp, so records can be ordered by month (Payments has no real date field). */
function monthSortKey(month: string | undefined): number {
    if (!month) return 0;
    const [monthName, year] = month.split(" ");
    return new Date(`${monthName} 1, ${year}`).getTime() || 0;
}

/**
 * Picks the Payments record to backfill: unpaid records only, deactivation's leftovers (Demoted)
 * first, newest month first. Returns undefined if every record is already paid.
 */
async function findRecordToBackfill(paymentIds: string[]) {
    const records = await Promise.all(paymentIds.map((id) => getRecord(PAYMENTS_TABLE, id)));
    const unpaid = records.filter((record) => record.fields["Month"] && !record.fields["date of payment"]);

    return unpaid.sort((a, b) => {
        const demotedDifference = Number(Boolean(b.fields["Demoted"])) - Number(Boolean(a.fields["Demoted"]));
        return demotedDifference || monthSortKey(b.fields["Month"] as string) - monthSortKey(a.fields["Month"] as string);
    })[0];
}

async function reactivate(slackId: string): Promise<void> {
    if (!SLACK_ID_PATTERN.test(slackId)) throw new Error(`"${slackId}" doesn't look like a Slack ID (expected something like U01ABC2DEF3).`);

    // Slack IDs are validated above, so interpolating into the formula is safe.
    const users = await getRecords(CLAUDE_USERS_TABLE, { filterByFormula: `{Slack ID} = "${slackId}"` });
    if (users.length === 0) throw new Error(`No Claude User has Slack ID ${slackId}.`);
    if (users.length > 1) {
        const emails = users.map((user) => user.fields["Email"]).join(", ");
        throw new Error(`Slack ID ${slackId} matches ${users.length} Claude Users (${emails}) — fix the Airtable data first.`);
    }

    const user = users[0]!;
    const email = (user.fields["Email"] as string) ?? user.id;
    if (!user.fields["account deactivated"]) {
        console.log(`${email} isn't marked as deactivated — nothing to do.`);
        return;
    }

    const paymentToBackfill = await findRecordToBackfill((user.fields["Payments"] as string[]) ?? []);
    const month = (paymentToBackfill?.fields["Month"] as string | undefined) ?? currentMonthLabel();
    console.log(
        paymentToBackfill
            ? `Will backfill the existing unpaid ${month} payment record (${paymentToBackfill.id}).`
            : `No unpaid payment record found — will create a new one for ${month}.`
    );

    // Ask for the txn before changing anything, so quitting at the prompt leaves the user deactivated.
    const { date, txnId } = await promptForPaymentProof();

    const proceed = await confirm({
        message: `Reactivate ${email} and mark ${month} paid on ${date}${txnId ? ` (txn ${txnId})` : ""}?`,
        default: true,
    });
    if (!proceed) {
        console.log("Aborted — no changes made.");
        return;
    }

    const paidFields: Record<string, string | boolean> = { "date of payment": date, Demoted: false };
    if (txnId) paidFields["txn"] = txnId;

    if (paymentToBackfill) {
        await updateRecords(PAYMENTS_TABLE, [{ id: paymentToBackfill.id, fields: paidFields }]);
    } else {
        const existingCodes = await fetchExistingCodes(PAYMENTS_TABLE, PAYMENT_CODE_FIELD);
        await createRecords(PAYMENTS_TABLE, [
            { Month: month, person: [user.id], [PAYMENT_CODE_FIELD]: generatePaymentCode(existingCodes), ...paidFields },
        ]);
    }
    // Last, so a failure above leaves the user still deactivated and the script safe to re-run.
    await updateRecords(CLAUDE_USERS_TABLE, [{ id: user.id, fields: { "account deactivated": false } }]);

    console.log(`Reactivated ${email}; ${month} marked paid.`);
    console.log("Reminder: restoring their actual Claude seat is still a manual step.");
}

const slackId = process.argv[2]?.trim();
if (!slackId) {
    console.error("Usage: bun scripts/reactivate.ts <slack-id>");
    process.exit(1);
}

try {
    await reactivate(slackId);
} catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
}
