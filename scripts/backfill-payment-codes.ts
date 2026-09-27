/**
 * One-time backfill: assigns a random 4-digit code to every existing "Claude Paying Orgs"
 * record missing recurring_pay_id, and every existing "Payments" record missing
 * payment-id-confirmation, so old rows can be matched against donation messages the same
 * way new ones are (see modules/billing.ts's messageMatchesPayee). New records get a code
 * at creation time already (billing.ts, add-payment.ts, add-user-to-airtable.ts) — this
 * only needs to run once for rows that predate that.
 */
import { getRecords, updateRecords } from "../modules/airtable";
import { generatePaymentCode } from "../modules/paymentCodes";

const ORGS_TABLE = process.env.AIRTABLE_ORGS_TABLE ?? "Claude Paying Orgs";
const PAYMENTS_TABLE = process.env.AIRTABLE_PAYMENTS_TABLE ?? "Payments";
const BATCH_SIZE = 10;

function chunk<T>(arr: T[], size: number): T[][] {
    return Array.from({ length: Math.ceil(arr.length / size) }, (_, i) => arr.slice(i * size, i * size + size));
}

async function backfill(table: string, field: string): Promise<void> {
    const records = await getRecords(table, { fields: [field] });
    const existingCodes = new Set(
        records.map((r) => r.fields[field] as string | undefined).filter((v): v is string => Boolean(v))
    );
    const missing = records.filter((r) => !r.fields[field]);

    console.log(`${table}: ${missing.length} of ${records.length} record(s) missing "${field}"`);
    if (missing.length === 0) return;

    const updates = missing.map((r) => ({ id: r.id, fields: { [field]: generatePaymentCode(existingCodes) } }));

    for (const batch of chunk(updates, BATCH_SIZE)) {
        await updateRecords(table, batch);
        console.log(`  updated batch of ${batch.length}`);
    }
}

await backfill(ORGS_TABLE, "recurring_pay_id");
await backfill(PAYMENTS_TABLE, "payment-id-confirmation");

console.log("Done.");
