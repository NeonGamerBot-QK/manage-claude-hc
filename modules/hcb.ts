import { search, select, input } from "@inquirer/prompts";
import { rateLimit } from "./ratelimit";

const HCB_BASE = "https://hcb.hackclub.com/api/v3";

export interface HcbUser {
    id: string;
    full_name: string;
}

export interface HcbTransaction {
    id: string;
    memo: string;
    amount_cents: number;
    date: string;
    type: string;
    pending: boolean;
    user?: HcbUser;
    card_charge?: { id: string; href: string };
}

export interface HcbDonation {
    id: string;
    amount_cents: number;
    donor: { name: string; anonymous: boolean };
    date: string;
    status: string;
    recurring: boolean;
}

// The "hq" org's transactions/donations feeds are ordered most-recent-first and only expose
// one page (50 items) per request. "hq" is Hack Club's whole general ledger — tens of
// thousands of transactions — so without pagination, a single page can cover as little as a
// few days. We page backward until a full page's oldest item predates `since`, then trim the
// overshoot, so callers reliably see everything back to the date they actually care about.
const DEFAULT_LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000; // 3 days — plenty for the Anthropic-charge poll
const MAX_PAGES = 100; // safety cap so a bad `since` can't page through the entire ledger

async function fetchPaginatedSince<T extends { date: string }>(path: string, since: Date): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
        const res = await fetch(`${HCB_BASE}${path}?page=${page}`);
        const data = (await res.json()) as T[];
        if (data.length === 0) break;
        all.push(...data);

        const oldestOnPage = Math.min(...data.map((item) => new Date(item.date).getTime()));
        if (oldestOnPage < since.getTime()) break;
    }
    return all.filter((item) => new Date(item.date) >= since);
}

async function fetchHqTransactions(since: Date = new Date(Date.now() - DEFAULT_LOOKBACK_MS)): Promise<HcbTransaction[]> {
    return fetchPaginatedSince<HcbTransaction>("/organizations/hq/transactions", since);
}

async function fetchHqDonations(since: Date = new Date(Date.now() - DEFAULT_LOOKBACK_MS)): Promise<HcbDonation[]> {
    return fetchPaginatedSince<HcbDonation>("/organizations/hq/donations", since);
}

async function fetchHqDonationLink(): Promise<string> {
    const res = await fetch(`${HCB_BASE}/organizations/hq`);
    const org = (await res.json()) as { donation_link?: string };
    return org.donation_link ?? "https://hcb.hackclub.com/donations/start/hq";
}

async function fetchOrgName(slug: string): Promise<string | undefined> {
    const res = await fetch(`${HCB_BASE}/organizations/${slug}`);
    if (!res.ok) return undefined;
    const org = (await res.json()) as { name?: string };
    return org.name;
}

export const getHqTransactions = rateLimit(fetchHqTransactions, 100);
export const getHqDonations = rateLimit(fetchHqDonations, 100);
export const getHqDonationLink = rateLimit(fetchHqDonationLink, 100);
export const getOrgName = rateLimit(fetchOrgName, 100);

export function isAnthropicCharge(tx: HcbTransaction): boolean {
    return (
        tx.type === "card_charge" &&
        tx.memo.toLowerCase().includes("anthropic")
        // && (tx.user?.full_name.toLowerCase().includes("sofia") ?? false)
    );
}

export interface PaymentSource {
    kind: "donation" | "hcb_org";
    name: string;
}

const DONATION_MEMO_PREFIX = "Donation from ";
const TRANSFER_MEMO_PREFIX = "Transfer from ";
const TRANSFER_TX_TYPES = new Set(["transfer", "ach_transfer", "wire_transfer"]);

/**
 * Classifies an HCB transaction as a personal donation or an incoming transfer from
 * another HCB org, reading who/what it came from straight out of the memo (e.g.
 * "Transfer from YSWS - Budget - Barnav" -> hcb_org "YSWS - Budget - Barnav"). Anything
 * else (card charges, internal HCB Clearinghouse/Operations shuffles, grant returns,
 * etc.) doesn't fit either shape and returns undefined.
 */
export function classifyPaymentSource(tx: HcbTransaction): PaymentSource | undefined {
    if (tx.type === "donation" && tx.memo.startsWith(DONATION_MEMO_PREFIX)) {
        return { kind: "donation", name: tx.memo.slice(DONATION_MEMO_PREFIX.length).trim() };
    }
    if (TRANSFER_TX_TYPES.has(tx.type) && tx.memo.startsWith(TRANSFER_MEMO_PREFIX)) {
        return { kind: "hcb_org", name: tx.memo.slice(TRANSFER_MEMO_PREFIX.length).trim() };
    }
    return undefined;
}

/**
 * Fetches the latest Anthropic invoice URL.
 * TODO: implement via Anthropic billing API or admin panel scrape
 */
export async function getLatestAnthropicInvoice(): Promise<string> {
    throw new Error("getLatestAnthropicInvoice: not yet implemented — wire up Anthropic billing API");
}

/**
 * Sends the invoice to HCB accounting for reimbursement.
 * TODO: replace with actual email send (Resend, Postmark, etc.)
 */
export async function sendInvoiceToHcb(invoiceUrl: string): Promise<void> {
    const hcbEmail = process.env.HCB_BILLING_EMAIL ?? "billing@hackclub.com";
    console.log(`[hcb] TODO: email ${invoiceUrl} to ${hcbEmail}`);
}

/** One-line label for an HCB transaction shown in search prompts. */
export function describeTransaction(tx: HcbTransaction): string {
    const dollars = (tx.amount_cents / 100).toFixed(2);
    const who = tx.user?.full_name ? ` — ${tx.user.full_name}` : "";
    const pendingTag = tx.pending ? " (pending)" : "";
    return `${tx.date.slice(0, 10)} · $${dollars} · ${tx.memo}${who}${pendingTag}`;
}

/**
 * Lets the user search HCB HQ's transactions (v3 API, hcb.hackclub.com/hq) to find
 * and link the transaction that proves a payment, instead of just trusting a
 * yes/no confirmation.
 */
export async function searchHcbTransaction(): Promise<HcbTransaction | undefined> {
    console.log("Fetching HCB HQ transactions…");
    const transactions = await getHqTransactions();

    return search<HcbTransaction | undefined>({
        message: "Search HCB HQ transactions (memo, name, or amount):",
        source: (term) => {
            const skipChoice = { name: "— None of these / skip —", value: undefined };
            if (!term) {
                return [skipChoice, ...transactions.slice(0, 20).map((tx) => ({ name: describeTransaction(tx), value: tx }))];
            }
            const needle = term.toLowerCase();
            const matches = transactions.filter(
                (tx) =>
                    tx.memo.toLowerCase().includes(needle) ||
                    tx.user?.full_name?.toLowerCase().includes(needle) ||
                    (tx.amount_cents / 100).toFixed(2).includes(needle)
            );
            return [skipChoice, ...matches.slice(0, 20).map((tx) => ({ name: describeTransaction(tx), value: tx }))];
        },
    });
}

export interface PaymentProof {
    date: string;
    txnId: string | undefined;
    source: PaymentSource | undefined;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Airtable's "date of payment" field only accepts a bare YYYY-MM-DD. */
function todayDateOnly(): string {
    return new Date().toISOString().slice(0, 10);
}

async function promptForManualProof(): Promise<PaymentProof> {
    const date = await input({
        message: "Payment date (YYYY-MM-DD):",
        default: todayDateOnly(),
        validate: (value) => DATE_PATTERN.test(value.trim()) || "Enter a date as YYYY-MM-DD",
    });
    const txnId = await input({ message: "HCB transaction ID (optional):" });

    return { date: date.trim(), txnId: txnId.trim() || undefined, source: undefined };
}

/**
 * Prompts for proof of a payment — either by looking up the matching transaction on
 * HCB HQ (auto-fills date/txn/source), typing the date and txn ID in by hand, or
 * skipping proof entirely (just today's date, no txn).
 */
export async function promptForPaymentProof(): Promise<PaymentProof> {
    const mode = await select({
        message: "How do you want to record proof of payment?",
        choices: [
            { name: "Look up the transaction on HCB HQ", value: "hcb" as const },
            { name: "Enter details manually", value: "manual" as const },
            { name: "Skip — no proof yet, just create the record", value: "skip" as const },
        ],
    });

    if (mode === "hcb") {
        const tx = await searchHcbTransaction();
        if (!tx) {
            console.log("No transaction selected — falling back to manual entry.");
            return promptForManualProof();
        }
        console.log(`Linked transaction ${tx.id} (${describeTransaction(tx)}).`);
        return { date: tx.date.slice(0, 10), txnId: tx.id, source: classifyPaymentSource(tx) };
    }

    if (mode === "manual") return promptForManualProof();

    return { date: todayDateOnly(), txnId: undefined, source: undefined };
}

export async function handleAnthropicCharge(tx: HcbTransaction, dryRun = false): Promise<void> {
    const dollars = (Math.abs(tx.amount_cents) / 100).toFixed(2);
    console.log(`[hcb] Anthropic charge by ${tx.user?.full_name}: $${dollars} on ${tx.date}`);
    // getLatestAnthropicInvoice isn't implemented yet (no Anthropic billing API wired up), so
    // there's nothing real to do here yet — just log the charge instead of throwing on every poll.
    console.log(`[hcb] ${dryRun ? "DRY RUN — " : ""}invoice forwarding not yet implemented, skipping tx ${tx.id}`);
}
