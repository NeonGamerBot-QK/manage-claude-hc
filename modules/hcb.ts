import { search, select, input } from "@inquirer/prompts";
import { rateLimit } from "./ratelimit";
import { sendSlackDm } from "./slack";
import { ADMIN_SLACK_ID, SKIP_SLACK } from "./config";
import { HCB_BASE, buildAuthorizeUrl, getHcbClient, loadCreds, refreshCreds, saveCreds } from "./hcbCreds";
import type { HcbCreds } from "./hcbCreds";

// HCB's v4 API (https://github.com/hackclub/hcb, dev-docs/v4-api/) replaces v3's
// unauthenticated public reads with OAuth2 Bearer tokens, and its `show_in_v4?` policy
// requires the token's user to actually be a reader/auditor/member of an org — being
// "transparent" (publicly visible on hcb.hackclub.com) is NOT enough on its own. So the
// token must belong to a Hack Club account that's a member of the HQ_ORG_SLUG org.
//
// There's no personal-access-token shortcut (see dev-docs/v4-api/standards.md#authentication)
// — credentials come from a one-time OAuth authorization (scripts/hcb-auth.ts) and live in
// the "HCB token" Airtable table (see modules/hcbCreds.ts). Access tokens expire after 2 hours and
// this module runs as a long-lived poller, so hcbFetch refreshes on a 401 and saves the new
// pair back to Airtable. If that fails too (refresh token revoked/expired), the admin gets
// a Slack DM with a fresh OAuth link.
const PAGE_LIMIT = 100; // v4's cursor pagination caps `limit` at 100 per page
const HQ_ORG_SLUG = "hq-claude-clearinghouse"; // the HCB org this bot polls for Claude charges/payments
const AUTH_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000; // don't re-DM the admin on every failing poll

let creds: HcbCreds | undefined;
let lastAuthAlertAt = 0;

async function getCreds(): Promise<HcbCreds> {
    creds ??= await loadCreds();
    if (!creds) throw new Error("No HCB credentials — set HCB_CLIENT_ID and fill the \"HCB token\" Airtable row by running `bun scripts/hcb-auth.ts`.");
    return creds;
}

async function fetchWithCreds(url: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
    const { accessToken } = await getCreds();
    return fetch(url, {
        method: init.method,
        headers: {
            Authorization: `Bearer ${accessToken}`,
            ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
}

/**
 * Tries to recover from a 401: first picks up the Airtable row if it was rewritten while we were
 * running (e.g. hcb-auth.ts was just re-run), otherwise uses the refresh token.
 * @returns true if we now hold different credentials worth retrying with.
 */
async function refreshAccessToken(): Promise<boolean> {
    const current = await getCreds();

    const stored = await loadCreds().catch(() => undefined);
    if (stored && stored.accessToken !== current.accessToken) {
        creds = stored;
        return true;
    }

    try {
        creds = await refreshCreds(current);
        await saveCreds(creds);
        console.log("[hcb] refreshed OAuth access token and saved it to Airtable");
        return true;
    } catch (err) {
        console.error("[hcb] token refresh failed:", err);
        return false;
    }
}

// HCB rotates the refresh token on every use, so two simultaneous refreshes with the same token
// make the second one fail (invalid_grant) and look like a revoked login. Calls that 401 together
// (e.g. the parallel transaction + donation fetches) therefore share one in-flight refresh.
let refreshInFlight: Promise<boolean> | undefined;

function recoverFromUnauthorized(): Promise<boolean> {
    refreshInFlight ??= refreshAccessToken().finally(() => {
        refreshInFlight = undefined;
    });
    return refreshInFlight;
}

/** DMs the admin a fresh OAuth link (at most once per cooldown) when HCB auth is unrecoverable. */
async function alertAdminAuthBroken(): Promise<void> {
    if (Date.now() - lastAuthAlertAt < AUTH_ALERT_COOLDOWN_MS) return;
    lastAuthAlertAt = Date.now();

    const clientId = getHcbClient()?.clientId;
    const link = clientId ? buildAuthorizeUrl(clientId) : "(no HCB client ID on file — set HCB_CLIENT_ID in the environment first)";
    const message = `🔑 The bot's HCB access stopped working (401 invalid_auth and the refresh token didn't work).

1. Open <${link}|this link> and approve access
2. Copy the \`code\` param from the localhost:3000 address bar it redirects to (the page won't load — that's expected)
3. Run \`bun scripts/hcb-auth.ts\` and paste it. The running bot picks up the new token on its own; no restart needed.`;

    if (SKIP_SLACK) {
        console.log(`[hcb] DRY RUN — would DM admin:\n${message}`);
        return;
    }
    await sendSlackDm(ADMIN_SLACK_ID, message);
}

async function hcbFetch(path: string, params: Record<string, string> = {}, init: { method?: string; body?: unknown } = {}): Promise<any> {
    const query = new URLSearchParams(params);
    const url = `${HCB_BASE}${path}${query.size ? `?${query}` : ""}`;

    let res = await fetchWithCreds(url, init);
    if (res.status === 401 && (await recoverFromUnauthorized())) {
        res = await fetchWithCreds(url, init);
    }

    if (res.status === 401) await alertAdminAuthBroken();

    if (!res.ok) {
        const body = await res.json().catch(() => undefined) as { error?: string; messages?: string[] } | undefined;
        const detail = body?.messages?.join("; ") ?? body?.error ?? res.statusText;
        throw new Error(`HCB API error (${res.status} on ${path}): ${detail}`);
    }

    lastAuthAlertAt = 0; // healthy again — a future break should alert immediately
    return res.json();
}

export interface HcbUser {
    id: string;
    full_name: string;
}

// v4 no longer returns a flat `type` string — a transaction's kind is instead the
// presence of one nested key (card_charge, donation, transfer, ...). We derive `type`
// from whichever of those keys is present so the rest of this module (and billing.ts)
// can keep matching against it the same way it did against v3's `type` field.
export type HcbTransactionType =
    | "card_charge"
    | "donation"
    | "transfer"
    | "ach_transfer"
    | "wire_transfer"
    | "wise_transfer"
    | "check"
    | "check_deposit"
    | "invoice"
    | "expense_payout"
    | "unknown";

const TX_KIND_FIELDS: HcbTransactionType[] = [
    "card_charge",
    "donation",
    "transfer",
    "ach_transfer",
    "wire_transfer",
    "wise_transfer",
    "check",
    "check_deposit",
    "invoice",
    "expense_payout",
];

export interface HcbTransaction {
    id: string;
    memo: string;
    /** For transfers, the "What is the transfer for?" text the sender typed (carries our PAY- codes). */
    reason?: string;
    /** For transfers, comments left on the transaction in HCB (filled by getHqPaymentTransactions). */
    comments?: string[];
    amount_cents: number;
    date: string;
    type: HcbTransactionType;
    pending: boolean;
    user?: HcbUser;
    /** IDs (tag_...) of the tags currently on the transaction. */
    tagIds: string[];
}

export interface HcbDonation {
    id: string;
    amount_cents: number;
    donor: { name: string };
    message: string;
    date: string;
    recurring: boolean;
    refunded: boolean;
}

interface RawHcbTransaction {
    id: string;
    date: string;
    amount_cents: number;
    memo: string;
    pending: boolean;
    card_charge?: { card?: { user?: { id: string; name: string } } };
    transfer?: { reason?: string | null };
    tags?: { id: string }[];
    [kind: string]: unknown;
}

interface RawHcbDonation {
    id: string;
    amount_cents: number;
    donor: { name: string };
    message: string | null;
    donated_at: string;
    recurring: boolean;
    refunded: boolean;
}

function normalizeTransaction(raw: RawHcbTransaction): HcbTransaction {
    const type = TX_KIND_FIELDS.find((kind) => raw[kind] != null) ?? "unknown";
    const cardUser = raw.card_charge?.card?.user;

    return {
        id: raw.id,
        memo: raw.memo,
        reason: raw.transfer?.reason ?? undefined,
        amount_cents: raw.amount_cents,
        date: raw.date,
        type,
        pending: raw.pending,
        user: cardUser ? { id: cardUser.id, full_name: cardUser.name } : undefined,
        tagIds: (raw.tags ?? []).map((tag) => tag.id),
    };
}

function normalizeDonation(raw: RawHcbDonation): HcbDonation {
    return {
        id: raw.id,
        amount_cents: raw.amount_cents,
        donor: { name: raw.donor.name },
        message: raw.message ?? "",
        date: raw.donated_at,
        recurring: raw.recurring,
        refunded: raw.refunded,
    };
}

// HQ_ORG_SLUG can have a lot of transactions, and v4's cursor pagination only returns
// one page (up to PAGE_LIMIT items) per request. We page backward (newest-first) until a
// full page's oldest item predates `since`, then trim the overshoot, so callers reliably
// see everything back to the date they actually care about.
const DEFAULT_LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000; // 3 days — plenty for the Anthropic-charge poll
const MAX_PAGES = 100; // safety cap so a bad `since` can't page through the entire ledger

async function fetchPaginatedSince<TRaw extends { id: string }, T extends { date: string }>(
    path: string,
    baseParams: Record<string, string>,
    since: Date,
    rawDate: (raw: TRaw) => string,
    normalize: (raw: TRaw) => T
): Promise<T[]> {
    const all: T[] = [];
    let after: string | undefined;

    for (let page = 0; page < MAX_PAGES; page++) {
        const params = { ...baseParams, limit: String(PAGE_LIMIT), ...(after ? { after } : {}) };
        const body = (await hcbFetch(path, params)) as { data: TRaw[]; has_more: boolean };
        if (body.data.length === 0) break;

        all.push(...body.data.map(normalize));

        const oldestOnPage = Math.min(...body.data.map((item) => new Date(rawDate(item)).getTime()));
        after = body.data[body.data.length - 1]!.id;
        if (oldestOnPage < since.getTime() || !body.has_more) break;
    }

    return all.filter((item) => new Date(item.date) >= since);
}

async function fetchHqTransactions(since: Date = new Date(Date.now() - DEFAULT_LOOKBACK_MS)): Promise<HcbTransaction[]> {
    // Transactions have no shallow top-level list route in v4 yet — only this org-nested one.
    return fetchPaginatedSince<RawHcbTransaction, HcbTransaction>(
        `/organizations/${HQ_ORG_SLUG}/transactions`,
        {},
        since,
        (raw) => raw.date,
        normalizeTransaction
    );
}

async function fetchHqDonations(since: Date = new Date(Date.now() - DEFAULT_LOOKBACK_MS)): Promise<HcbDonation[]> {
    // Donations only have a shallow top-level list route; org scoping is a query param.
    return fetchPaginatedSince<RawHcbDonation, HcbDonation>(
        "/donations",
        { organization_id: HQ_ORG_SLUG },
        since,
        (raw) => raw.donated_at,
        normalizeDonation
    );
}

// v4's organization object dropped v3's `donation_link` field entirely, but the public
// donation page route itself (unrelated to the API version) is still stable, so we build
// it directly instead of round-tripping through the API.
async function fetchHqDonationLink(): Promise<string> {
    return `https://hcb.hackclub.com/donations/start/${HQ_ORG_SLUG}`;
}

async function fetchOrgName(slug: string): Promise<string | undefined> {
    try {
        const org = (await hcbFetch(`/organizations/${encodeURIComponent(slug)}`)) as { name?: string };
        return org.name;
    } catch {
        return undefined;
    }
}

/** Current spendable balance of the HQ org, in cents (v4 only returns it when asked via `expand`). */
async function fetchHqBalanceCents(): Promise<number> {
    const org = (await hcbFetch(`/organizations/${HQ_ORG_SLUG}`, { expand: "balance_cents" })) as { balance_cents?: number };
    if (typeof org.balance_cents !== "number") throw new Error("HCB did not return balance_cents for the HQ org");
    return org.balance_cents;
}

/** Text of every comment on a transaction, oldest first (v4 `GET /comments?transaction_id=`). */
async function fetchTransactionComments(transactionId: string): Promise<string[]> {
    const comments = (await hcbFetch("/comments", { transaction_id: transactionId })) as { content?: string | null }[];
    return comments.map((comment) => comment.content ?? "").filter(Boolean);
}

const getTransactionComments = rateLimit(fetchTransactionComments, 100);

// Payers sometimes put the PAY- code in an HCB comment instead of the transfer's reason, so
// payment matching needs those too. Comments cost one request per transaction, so only
// transfers that don't already carry a PAY- code get looked up. One failed lookup is logged
// and skipped so it can't take the whole billing check down.
async function fetchHqPaymentTransactions(since: Date): Promise<HcbTransaction[]> {
    const transactions = await fetchHqTransactions(since);
    await Promise.all(
        transactions
            .filter((tx) => tx.type === "transfer" && !`${tx.memo} ${tx.reason ?? ""}`.includes("PAY-"))
            .map(async (tx) => {
                try {
                    tx.comments = await getTransactionComments(tx.id);
                } catch (err) {
                    console.error(`[hcb] couldn't read comments on ${tx.id}:`, err);
                }
            })
    );
    return transactions;
}

/** Everything a transfer says about what it pays for: memo, reason and comments. */
export function getTransferText(tx: HcbTransaction): string {
    return [tx.memo, tx.reason, ...(tx.comments ?? [])].filter(Boolean).join(" ");
}

/**
 * Puts a tag on an HCB transaction. v4's update REPLACES the transaction's whole tag list,
 * so the tags it already has are sent along too — otherwise tagging would wipe them.
 */
export async function addTagToHqTransaction(tx: HcbTransaction, tagId: string): Promise<void> {
    if (tx.tagIds.includes(tagId)) return;
    await hcbFetch(`/organizations/${HQ_ORG_SLUG}/transactions/${tx.id}`, {}, {
        method: "PATCH",
        body: { tag_ids: [...tx.tagIds, tagId] },
    });
    tx.tagIds.push(tagId);
}

export const getHqTransactions = rateLimit(fetchHqTransactions, 100);
export const getHqPaymentTransactions = rateLimit(fetchHqPaymentTransactions, 100);
export const getHqBalanceCents = rateLimit(fetchHqBalanceCents, 100);
export const getHqDonations = rateLimit(fetchHqDonations, 100);
export const getHqDonationLink = fetchHqDonationLink;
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
const TRANSFER_TX_TYPES = new Set<HcbTransactionType>(["transfer", "ach_transfer", "wire_transfer"]);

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
 * Lets the user search the HCB Claude Clearinghouse org's transactions (v4 API,
 * hcb.hackclub.com/hq-claude-clearinghouse) to find and link the transaction that
 * proves a payment, instead of just trusting a yes/no confirmation.
 */
export async function searchHcbTransaction(): Promise<HcbTransaction | undefined> {
    console.log("Fetching HCB Claude Clearinghouse transactions…");
    const transactions = await getHqTransactions();

    return search<HcbTransaction | undefined>({
        message: "Search HCB Claude Clearinghouse transactions (memo, name, or amount):",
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
 * HCB Claude Clearinghouse (auto-fills date/txn/source), typing the date and txn ID in
 * by hand, or skipping proof entirely (just today's date, no txn).
 */
export async function promptForPaymentProof(): Promise<PaymentProof> {
    const mode = await select({
        message: "How do you want to record proof of payment?",
        choices: [
            { name: "Look up the transaction on HCB Claude Clearinghouse", value: "hcb" as const },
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

/** Slack line telling payers how to categorise an HCB transfer when they don't use our prefilled link. */
export const TRANSFER_CATEGORY_NOTE = "_Transferring from your HCB org? Set it as a *Payment* in the *Software / subscriptions* category._";

/**
 * Prefilled HCB org-to-org transfer form. Transfers are filed as a "Payment" in the
 * "Software / subscriptions" category, as HCB asked, so every Claude seat is categorised the
 * same way. The payer still picks their own source org on HCB's form.
 * @param amountCents - Transfer amount in cents.
 * @param message - Memo carrying the PAY- code that payment matching looks for.
 * @returns the full transfer URL.
 */
export function buildHcbTransferUrl(amountCents: number, message: string): string {
    const url = new URL("https://hcb.hackclub.com/disbursements/new");
    url.searchParams.set("amount", String(amountCents));
    url.searchParams.set("message", message);
    url.searchParams.set("transfer_type", "payment");
    url.searchParams.set("disbursement[payment_category_slug]", "software-subscriptions");
    return url.toString();
}
