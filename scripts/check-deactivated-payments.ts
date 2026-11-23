/**
 * Read-only: checks whether any deactivated Claude User has finally paid.
 *
 * For each user with "account deactivated" checked, looks at the unpaid Payments record that
 * deactivation left behind and searches the HQ Claude Clearinghouse's donations and incoming
 * transfers for one carrying that record's PAY- code with at least the seat price. Matches are
 * printed with the Slack ID to hand to `bun scripts/reactivate.ts`. Nothing is written.
 *
 * Usage: bun scripts/check-deactivated-payments.ts
 */
import { getRecords, getRecord } from "../modules/airtable";
import { getHqDonations, getHqPaymentTransactions, getTransferText, describeTransaction } from "../modules/hcb";
import { SEAT_PRICE_USD, PREMIUM_SEAT_PRICE_USD } from "../modules/config";

const CLAUDE_USERS_TABLE = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
const PAYMENTS_TABLE = process.env.AIRTABLE_PAYMENTS_TABLE ?? "Payments";
const PAYMENT_CODE_FIELD = "payment-id-confirmation";

/** Where a transaction/donation matched, in a form that's printable either way. */
interface FoundPayment {
    description: string;
    amountCents: number;
    searchableText: string;
}

/** Everything an unpaid deactivation record could be paid with, flattened to one comparable shape. */
async function loadIncomingPayments(): Promise<FoundPayment[]> {
    const since = new Date(0);
    const [donations, transactions] = await Promise.all([getHqDonations(since), getHqPaymentTransactions(since)]);

    const fromDonations = donations
        .filter((donation) => !donation.refunded)
        .map((donation) => ({
            description: `donation ${donation.id} · ${donation.date.slice(0, 10)} · $${(donation.amount_cents / 100).toFixed(2)} from ${donation.donor.name}`,
            amountCents: donation.amount_cents,
            searchableText: donation.message ?? "",
        }));
    const fromTransfers = transactions
        .filter((tx) => tx.amount_cents > 0)
        .map((tx) => ({ description: `txn ${tx.id} · ${describeTransaction(tx)}`, amountCents: tx.amount_cents, searchableText: getTransferText(tx) }));

    return [...fromDonations, ...fromTransfers];
}

/** The newest unpaid record deactivation marked Demoted, or undefined if the user has none. */
async function findDemotedUnpaidRecord(paymentIds: string[]) {
    const records = await Promise.all(paymentIds.map((id) => getRecord(PAYMENTS_TABLE, id)));
    return records.filter((record) => record.fields["Demoted"] && !record.fields["date of payment"]).at(-1);
}

async function checkDeactivatedPayments(): Promise<void> {
    const users = await getRecords(CLAUDE_USERS_TABLE);
    const deactivated = users.filter((user) => user.fields["account deactivated"]);
    console.log(`${deactivated.length} deactivated user(s). Fetching HCB payments…`);
    if (deactivated.length === 0) return;

    const incoming = await loadIncomingPayments();
    let paidCount = 0;

    for (const user of deactivated) {
        const email = (user.fields["Email"] as string) ?? user.id;
        const slackId = (user.fields["Slack ID"] as string | undefined) ?? "(no Slack ID)";
        const dueCents = (user.fields["premium"] ? PREMIUM_SEAT_PRICE_USD : SEAT_PRICE_USD) * 100;

        const record = await findDemotedUnpaidRecord((user.fields["Payments"] as string[]) ?? []);
        const code = record?.fields[PAYMENT_CODE_FIELD] as string | undefined;
        if (!record || !code) {
            console.log(`? ${email} (${slackId}) — no unpaid deactivation record with a PAY- code to match against; check by hand.`);
            continue;
        }

        const match = incoming.find((payment) => payment.amountCents >= dueCents && payment.searchableText.includes(`PAY-${code}`));
        if (match) {
            paidCount++;
            console.log(`✓ ${email} (${slackId}) PAID — ${match.description}\n    reactivate with: bun scripts/reactivate.ts ${slackId}`);
        } else {
            console.log(`✗ ${email} (${slackId}) — still nothing for ${record.fields["Month"]} (PAY-${code}).`);
        }
    }

    console.log(`${paidCount} of ${deactivated.length} deactivated user(s) have paid.`);
}

try {
    await checkDeactivatedPayments();
} catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
}
