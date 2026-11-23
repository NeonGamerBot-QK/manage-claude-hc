/**
 * Tags every payment on the HQ Claude Clearinghouse HCB org with the "claude payment" tag.
 *
 * "Payment" means what billing.ts treats as one: an incoming donation or "Transfer from <org>"
 * (see classifyPaymentSource) — card charges and everything else are left alone. Safe to re-run:
 * transactions that already carry the tag are skipped, and existing tags are preserved.
 *
 * The tag's ID comes from the public v3 API (v4's tag list needs the tags:read scope, v3's
 * transaction listing exposes each transaction's tags for free).
 *
 * Usage: bun scripts/tag-claude-payments.ts [--dry-run]
 */
import { addTagToHqTransaction, classifyPaymentSource, describeTransaction, getHqTransactions } from "../modules/hcb";

const TAG_LABEL = "claude payment";
const V3_TRANSACTIONS_URL = "https://hcb.hackclub.com/api/v3/organizations/hq-claude-clearinghouse/transactions";
const V3_PAGE_SIZE = 100;
const V3_MAX_PAGES = 100; // safety cap so a bad response can't loop forever

const dryRun = process.argv.includes("--dry-run");

/** Finds the ID of the tag with the given label by scanning v3 transactions' tags. */
async function findTagIdViaV3(label: string): Promise<string> {
    for (let page = 1; page <= V3_MAX_PAGES; page++) {
        const res = await fetch(`${V3_TRANSACTIONS_URL}?per_page=${V3_PAGE_SIZE}&page=${page}`);
        if (!res.ok) throw new Error(`HCB v3 API error (${res.status}) while looking up the "${label}" tag`);

        const transactions = (await res.json()) as { tags?: { id: string; label: string }[] }[];
        if (transactions.length === 0) break;

        for (const transaction of transactions) {
            const match = transaction.tags?.find((tag) => tag.label.toLowerCase() === label.toLowerCase());
            if (match) return match.id;
        }
        if (transactions.length < V3_PAGE_SIZE) break;
    }
    throw new Error(`No transaction on the org has a "${label}" tag yet — tag one by hand in HCB first so its ID can be found.`);
}

const tagId = await findTagIdViaV3(TAG_LABEL);
console.log(`Tag "${TAG_LABEL}" is ${tagId}.`);

console.log("Fetching all HQ transactions…");
const transactions = await getHqTransactions(new Date(0));
const payments = transactions.filter((tx) => tx.amount_cents > 0 && classifyPaymentSource(tx) !== undefined);
const untagged = payments.filter((tx) => !tx.tagIds.includes(tagId));

console.log(`${payments.length} payment(s) of ${transactions.length} transaction(s); ${untagged.length} still need the tag.`);

let failures = 0;
for (const tx of untagged) {
    if (dryRun) {
        console.log(`DRY RUN — would tag ${tx.id}: ${describeTransaction(tx)}`);
        continue;
    }
    try {
        await addTagToHqTransaction(tx, tagId);
        console.log(`Tagged ${tx.id}: ${describeTransaction(tx)}`);
    } catch (err) {
        failures++;
        console.error(`Failed to tag ${tx.id}:`, err instanceof Error ? err.message : err);
    }
}

console.log(failures ? `Done with ${failures} failure(s).` : "Done.");
process.exit(failures ? 1 : 0);
