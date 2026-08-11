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

async function fetchHqTransactions(): Promise<HcbTransaction[]> {
    const res = await fetch(`${HCB_BASE}/organizations/hq/transactions`);
    return res.json() as Promise<HcbTransaction[]>;
}

async function fetchHqDonations(): Promise<HcbDonation[]> {
    const res = await fetch(`${HCB_BASE}/organizations/hq/donations`);
    return res.json() as Promise<HcbDonation[]>;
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

export async function handleAnthropicCharge(tx: HcbTransaction, dryRun = false): Promise<void> {
    const dollars = (Math.abs(tx.amount_cents) / 100).toFixed(2);
    console.log(`[hcb] Anthropic charge by ${tx.user?.full_name}: $${dollars} on ${tx.date}`);
    // getLatestAnthropicInvoice isn't implemented yet (no Anthropic billing API wired up), so
    // there's nothing real to do here yet — just log the charge instead of throwing on every poll.
    console.log(`[hcb] ${dryRun ? "DRY RUN — " : ""}invoice forwarding not yet implemented, skipping tx ${tx.id}`);
}
