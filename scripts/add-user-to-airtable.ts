import { input, select, confirm } from "@inquirer/prompts";
import { getRecords, createRecords } from "../modules/airtable";
import { generatePaymentCode, fetchExistingCodes } from "../modules/paymentCodes";
import { promptForPaymentProof } from "../modules/hcb";
import { recordHcbSourceOrg } from "../modules/billing";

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

    const existingCodes = await fetchExistingCodes(ORGS_TABLE, "recurring_pay_id");
    const fields: Record<string, string> = {
        "Paid From": label.trim(),
        recurring_pay_id: generatePaymentCode(existingCodes),
    };
    if (payingSlackId.trim()) fields["paying slack ID"] = payingSlackId.trim();
    if (hcbOrgSource.trim()) fields["HCB Org Source"] = hcbOrgSource.trim();

    const created = await createRecords(ORGS_TABLE, [fields]);
    const orgRecord = created[0];
    if (!orgRecord) throw new Error(`Airtable did not return the created ${ORGS_TABLE} record.`);

    console.log(`Created ${ORGS_TABLE} record "${label.trim()}".`);
    return { id: orgRecord.id, label: label.trim() };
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

    const { date: paymentDate, txnId, source } = hasPaid
        ? await promptForPaymentProof()
        : { date: todayDateOnly(), txnId: undefined, source: undefined };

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
        const existingCodes = await fetchExistingCodes(PAYMENTS_TABLE, "payment-id-confirmation");
        const fields: Record<string, string | string[]> = {
            Month: currentMonthLabel(),
            payee: [orgId],
            person: [userRecord.id],
            "date of payment": paymentDate,
            "payment-id-confirmation": generatePaymentCode(existingCodes),
        };
        if (txnId) fields["txn"] = txnId;

        await createRecords(PAYMENTS_TABLE, [fields]);
        console.log(`Created ${PAYMENTS_TABLE} record marking ${email} paid for ${currentMonthLabel()}.`);
    }

    await recordHcbSourceOrg(orgId, orgLabel, source);

    console.log("Done.");
}

await addUser();
