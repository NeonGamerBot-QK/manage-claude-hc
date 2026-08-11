import { input, select, confirm, search } from "@inquirer/prompts";
import { getRecords, getRecord, createRecords, updateRecords } from "../modules/airtable";
import { getHqTransactions, classifyPaymentSource } from "../modules/hcb";
import type { HcbTransaction, PaymentSource } from "../modules/hcb";

const CLAUDE_USERS_TABLE = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
const ORGS_TABLE = process.env.AIRTABLE_ORGS_TABLE ?? "Claude Paying Orgs";
const PAYMENTS_TABLE = process.env.AIRTABLE_PAYMENTS_TABLE ?? "Payments";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NEW_ORG_SENTINEL = "__create_new_org__";

/**
 * Same "Month Year" label format billing.ts uses for Payments records
 * (e.g. "August 2026"), so a manually-added payment lines up with the
 * automated monthly billing check.
 */
function currentMonthLabel(): string {
    const now = new Date();
    return `${now.toLocaleString("en-US", { month: "long" })} ${now.getFullYear()}`;
}

/** Airtable's "date of payment" field only accepts a bare YYYY-MM-DD. */
function todayDateOnly(): string {
    return new Date().toISOString().slice(0, 10);
}

/**
 * Prompts for a brand-new Claude Paying Org and creates it in Airtable.
 * "Amount Due Monthly" and "Num Users" are formula fields (Num Users × $8/seat)
 * driven by the linked "Claude Users", so they aren't set here — they populate
 * on their own once addUser() links the new Claude User to this org below.
 */
async function promptForNewOrg(): Promise<{ id: string; label: string }> {
    const label = await input({
        message: "New group name (Paid From):",
        validate: (value) => value.trim().length > 0 || "Enter a name",
    });

    const payingSlackId = await input({
        message: "Paying Slack ID (optional, leave blank to default to the first member):",
    });

    const hcbOrgSource = await input({
        message: "HCB org slug for disbursement matching (optional):",
    });

    const fields: Record<string, string> = { "Paid From": label.trim() };
    if (payingSlackId.trim()) fields["paying slack ID"] = payingSlackId.trim();
    if (hcbOrgSource.trim()) fields["HCB Org Source"] = hcbOrgSource.trim();

    const created = await createRecords(ORGS_TABLE, [fields]);
    const orgRecord = created[0];
    if (!orgRecord) throw new Error(`Airtable did not return the created ${ORGS_TABLE} record.`);

    console.log(`Created ${ORGS_TABLE} record "${label.trim()}".`);
    return { id: orgRecord.id, label: label.trim() };
}

/** One-line label for an HCB transaction shown in the search prompt. */
function describeTransaction(tx: HcbTransaction): string {
    const dollars = (tx.amount_cents / 100).toFixed(2);
    const who = tx.user?.full_name ? ` — ${tx.user.full_name}` : "";
    const pendingTag = tx.pending ? " (pending)" : "";
    return `${tx.date.slice(0, 10)} · $${dollars} · ${tx.memo}${who}${pendingTag}`;
}

/**
 * Lets the user search HCB HQ's transactions (v3 API, hcb.hackclub.com/hq) to find
 * and link the transaction that proves this payment, instead of just trusting a
 * yes/no confirmation.
 */
async function searchHcbTransaction(): Promise<HcbTransaction | undefined> {
    console.log("Fetching HCB HQ transactions…");
    const transactions = await getHqTransactions();

    const result = await search<HcbTransaction | undefined>({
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

    return result;
}

async function promptForUser() {
    const email = await input({
        message: "Email:",
        validate: (value) => EMAIL_PATTERN.test(value.trim()) || "Enter a valid email address",
    });

    console.log("Fetching Claude Paying Orgs…");
    const orgRecords = await getRecords(ORGS_TABLE, { fields: ["Paid From"] });
    const orgChoices = orgRecords
        .map((r) => ({ name: (r.fields["Paid From"] as string) ?? r.id, value: r.id }))
        .sort((a, b) => a.name.localeCompare(b.name));

    const orgSelection = await select({
        message: "Group (Claude Paying Org):",
        choices: [{ name: "+ Create new group…", value: NEW_ORG_SENTINEL }, ...orgChoices],
    });

    const { orgId, orgLabel } =
        orgSelection === NEW_ORG_SENTINEL
            ? await promptForNewOrg().then(({ id, label }) => ({ orgId: id, orgLabel: label }))
            : { orgId: orgSelection, orgLabel: orgChoices.find((o) => o.value === orgSelection)!.name };

    const hasPaid = await confirm({
        message: "Have they paid yet?",
        default: false,
    });

    let paymentDate = todayDateOnly();
    let txnId: string | undefined;
    let source: PaymentSource | undefined;

    if (hasPaid) {
        const wantsToLink = await confirm({
            message: "Link the matching HCB transaction as proof?",
            default: true,
        });
        if (wantsToLink) {
            const tx = await searchHcbTransaction();
            if (tx) {
                paymentDate = tx.date.slice(0, 10);
                txnId = tx.id;
                source = classifyPaymentSource(tx);
                console.log(`Linked transaction ${tx.id} (${describeTransaction(tx)}).`);
            }
        }
    }

    return { email: email.trim(), orgId, orgLabel, hasPaid, paymentDate, txnId, source };
}

async function addUser(): Promise<void> {
    const { email, orgId, orgLabel, hasPaid, paymentDate, txnId, source } = await promptForUser();

    const existing = await getRecords(CLAUDE_USERS_TABLE, {
        fields: ["Email"],
        filterByFormula: `LOWER({Email}) = "${email.toLowerCase()}"`,
    });

    if (existing.length > 0) {
        const proceed = await confirm({
            message: `A "${CLAUDE_USERS_TABLE}" record for ${email} already exists — create another one anyway?`,
            default: false,
        });
        if (!proceed) {
            console.log("Aborted — no changes made.");
            return;
        }
    }

    const created = await createRecords(CLAUDE_USERS_TABLE, [
        { Email: email, "Claude Paying Orgs": [orgId] },
    ]);
    const userRecord = created[0];
    if (!userRecord) throw new Error(`Airtable did not return the created ${CLAUDE_USERS_TABLE} record.`);
    console.log(`Created ${CLAUDE_USERS_TABLE} record for ${email} in group "${orgLabel}".`);

    if (hasPaid) {
        const fields: Record<string, string | string[]> = {
            Month: currentMonthLabel(),
            payee: [orgId],
            person: [userRecord.id],
            "date of payment": paymentDate,
        };
        if (txnId) fields["txn"] = txnId;

        await createRecords(PAYMENTS_TABLE, [fields]);
        console.log(`Created ${PAYMENTS_TABLE} record marking ${email} paid for ${currentMonthLabel()}.`);
    }

    await recordPaymentSource(orgId, orgLabel, source);

    console.log("Done.");
}

/**
 * Every time a linked transaction resolves to a real payment source, record it —
 * a "Transfer from X" names the HCB org that's actually paying and gets written to
 * the org's "HCB Source Org" field (never overwriting an already-curated value); a
 * "Donation from X" is a personal donor, not an HCB org, so there's nothing to set
 * there — just note it for whoever's watching the script run.
 */
async function recordPaymentSource(orgId: string, orgLabel: string, source: PaymentSource | undefined): Promise<void> {
    if (!source) return;

    if (source.kind === "donation") {
        console.log(`Linked transaction is a personal donation from "${source.name}" — not an HCB org, leaving "HCB Source Org" as-is.`);
        return;
    }

    const orgRecord = await getRecord(ORGS_TABLE, orgId);
    if (orgRecord.fields["HCB Source Org"]) {
        console.log(`"${orgLabel}" already has an "HCB Source Org" on file — leaving it as "${orgRecord.fields["HCB Source Org"]}".`);
        return;
    }

    await updateRecords(ORGS_TABLE, [{ id: orgId, fields: { "HCB Source Org": source.name } }]);
    console.log(`Set "HCB Source Org" for "${orgLabel}" to "${source.name}".`);
}

await addUser();
