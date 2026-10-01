import { getRecords } from "./airtable";

const CODE_LENGTH = 4;

// Pending-invite payments (see invites.ts) carry this prefix on their code. They sit in the
// Payments table with a Month set, so billing.ts uses the prefix to tell them apart from a
// group's real monthly bill and ignore them.
export const INVITE_CODE_PREFIX = "INV";

export function isInviteCode(code: unknown): boolean {
    return typeof code === "string" && code.startsWith(INVITE_CODE_PREFIX);
}

/**
 * Generates a random 4-digit code not already in `existing`, and reserves it by adding
 * it to the set — so repeated calls against the same set (e.g. looping over every payee
 * in a single billing run) never hand out the same code twice.
 */
export function generatePaymentCode(existing: Set<string>): string {
    let code: string;
    do {
        code = String(Math.floor(Math.random() * 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, "0");
    } while (existing.has(code));
    existing.add(code);
    return code;
}

/** Fetches every non-empty value of `field` in `table`, to seed generatePaymentCode's collision check. */
export async function fetchExistingCodes(table: string, field: string): Promise<Set<string>> {
    const records = await getRecords(table, { fields: [field] });
    return new Set(records.map((r) => r.fields[field] as string | undefined).filter((v): v is string => Boolean(v)));
}
