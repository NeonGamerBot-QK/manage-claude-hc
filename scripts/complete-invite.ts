/**
 * Manually completes a pending invite against a specific HCB transaction/donation ID — for
 * when someone paid the right amount but without the invite's PAY- code, so the poller
 * (correctly) refused to auto-match it. Does exactly what the poller does on a match:
 * links the person to their group, stamps the payment, and DMs the admin to create the account.
 *
 *   bun --env-file=.env scripts/complete-invite.ts <email> <txn_or_donation_id>
 */
import { fetchPendingInvites, completeInvite } from "../modules/invites";
import { getHqDonations, getHqTransactions } from "../modules/hcb";

const [rawEmail, paymentId] = process.argv.slice(2);
if (!rawEmail || !paymentId) {
    console.error("Usage: bun --env-file=.env scripts/complete-invite.ts <email> <txn_or_donation_id>");
    process.exit(1);
}
const email = rawEmail.trim().toLowerCase();

try {
    const invite = (await fetchPendingInvites()).find((pending) => pending.email.toLowerCase() === email);
    if (!invite) throw new Error(`No pending invite for ${email}.`);

    // Look the payment up on HCB rather than trusting the ID, so the date and amount are real.
    // Day granularity: HCB transactions carry a date but no time (see checkPendingInvites).
    const since = new Date(invite.createdAt.toISOString().slice(0, 10));
    const [donations, transactions] = await Promise.all([getHqDonations(since), getHqTransactions(since)]);
    const found =
        donations.find((donation) => donation.id === paymentId) ?? transactions.find((transaction) => transaction.id === paymentId);
    if (!found) throw new Error(`${paymentId} not found on HCB since ${since.toISOString()}.`);

    await completeInvite(invite, { id: found.id, date: found.date.slice(0, 10) });
    console.log(`Completed invite for ${email} with ${found.id} ($${found.amount_cents / 100}, ${found.date.slice(0, 10)}).`);
} catch (err) {
    console.error("Failed to complete invite:", err instanceof Error ? err.message : err);
    process.exit(1);
}
process.exit(0);
