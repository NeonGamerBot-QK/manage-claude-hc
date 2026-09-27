/**
 * Records a new Payments entry for an existing Claude Paying Org, either by looking up
 * the matching transaction on HCB HQ or by entering the payment details manually.
 */
import { input, select, confirm, checkbox } from "@inquirer/prompts";
import { getRecords, createRecords } from "../modules/airtable";
import { generatePaymentCode, fetchExistingCodes } from "../modules/paymentCodes";
import { promptForPaymentProof } from "../modules/hcb";
import { recordHcbSourceOrg } from "../modules/billing";

const CLAUDE_USERS_TABLE = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
const ORGS_TABLE = process.env.AIRTABLE_ORGS_TABLE ?? "Claude Paying Orgs";
const PAYMENTS_TABLE = process.env.AIRTABLE_PAYMENTS_TABLE ?? "Payments";

/** Same "Month Year" label format billing.ts uses for Payments records (e.g. "August 2026"). */
function currentMonthLabel(): string {
    const now = new Date();
    return `${now.toLocaleString("en-US", { month: "long" })} ${now.getFullYear()}`;
}

interface OrgChoice {
    id: string;
    label: string;
    claudeUserIds: string[];
}

async function promptForOrg(): Promise<OrgChoice> {
    console.log("Fetching Claude Paying Orgs…");
    const orgRecords = await getRecords(ORGS_TABLE, { fields: ["Paid From", "Claude Users"] });
    const choices = orgRecords
        .map((r) => ({
            name: (r.fields["Paid From"] as string) ?? r.id,
            value: {
                id: r.id,
                label: (r.fields["Paid From"] as string) ?? r.id,
                claudeUserIds: (r.fields["Claude Users"] as string[]) ?? [],
            } satisfies OrgChoice,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

    return select({ message: "Group (Claude Paying Org):", choices });
}

async function promptForMonth(): Promise<string> {
    const useCurrentMonth = await confirm({
        message: `Record this payment for the current month (${currentMonthLabel()})?`,
        default: true,
    });
    if (useCurrentMonth) return currentMonthLabel();

    return input({
        message: 'Month (format "Month Year", e.g. "July 2026"):',
        validate: (value) => value.trim().length > 0 || "Enter a month",
    });
}

async function promptForPersons(org: OrgChoice): Promise<string[]> {
    if (org.claudeUserIds.length === 0) {
        console.warn(`"${org.label}" has no linked Claude Users — the payment record will have no "person" set.`);
        return [];
    }
    if (org.claudeUserIds.length === 1) return org.claudeUserIds;

    console.log("Fetching Claude Users…");
    const userRecords = await Promise.all(org.claudeUserIds.map((id) => getRecords(CLAUDE_USERS_TABLE, { filterByFormula: `RECORD_ID() = "${id}"` })));
    const emailById = new Map(userRecords.flat().map((r) => [r.id, (r.fields["Email"] as string) ?? r.id]));

    return checkbox({
        message: "Which group member(s) does this payment cover?",
        choices: org.claudeUserIds.map((id) => ({ name: emailById.get(id) ?? id, value: id, checked: true })),
    });
}

async function findExistingPayment(orgId: string, month: string): Promise<boolean> {
    const existing = await getRecords(PAYMENTS_TABLE, {
        filterByFormula: `AND({Month} = "${month}", FIND("${orgId}", ARRAYJOIN({payee})))`,
    });
    return existing.length > 0;
}

async function addPayment(): Promise<void> {
    const org = await promptForOrg();
    const month = await promptForMonth();

    if (await findExistingPayment(org.id, month)) {
        const proceed = await confirm({
            message: `A ${PAYMENTS_TABLE} record for "${org.label}" already exists for ${month} — create another one anyway?`,
            default: false,
        });
        if (!proceed) {
            console.log("Aborted — no changes made.");
            return;
        }
    }

    const personIds = await promptForPersons(org);
    const { date, txnId, source } = await promptForPaymentProof();

    const existingCodes = await fetchExistingCodes(PAYMENTS_TABLE, "payment-id-confirmation");
    const fields: Record<string, string | string[]> = {
        Month: month,
        payee: [org.id],
        person: personIds,
        "date of payment": date,
        "payment-id-confirmation": generatePaymentCode(existingCodes),
    };
    if (txnId) fields["txn"] = txnId;

    await createRecords(PAYMENTS_TABLE, [fields]);
    console.log(`Created ${PAYMENTS_TABLE} record for "${org.label}" — ${month}, paid ${date}${txnId ? ` (txn ${txnId})` : ""}.`);

    await recordHcbSourceOrg(org.id, org.label, source);

    console.log("Done.");
}

await addPayment();
