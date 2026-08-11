import { getRecords, createRecords, updateRecords } from "../modules/airtable";
import type Airtable from "airtable";

const TABLE = "Claude Users";
const HAR_PATH = new URL("../claude.ai.har", import.meta.url).pathname;
const TARGET_URL_PATTERN = /\/members_v2\?/;
const BATCH_SIZE = 10;

interface HarMember {
    account: {
        tagged_id: string;
        uuid: string;
        full_name: string;
        email_address: string;
    };
    role: string;
}

function chunk<T>(arr: T[], size: number): T[][] {
    return Array.from({ length: Math.ceil(arr.length / size) }, (_, i) =>
        arr.slice(i * size, i * size + size)
    );
}

/**
 * Pulls every members_v2 response body out of a HAR capture (the HAR typically contains
 * several paginated requests, plus a separate owner/admin-role query, each covering a
 * different slice of the org) instead of hitting the live (cookie-authenticated) endpoint.
 * Members are deduped by uuid since the paginated and role-filtered requests overlap.
 */
async function extractMembers(): Promise<HarMember[]> {
    const har = JSON.parse(await Bun.file(HAR_PATH).text());
    const entries = har.log.entries.filter((e: any) => TARGET_URL_PATTERN.test(e.request.url));
    if (entries.length === 0) throw new Error("No matching members_v2 requests found in HAR");

    const byUuid = new Map<string, HarMember>();
    for (const entry of entries) {
        const body = JSON.parse(entry.response.content.text);
        for (const d of body.data) {
            const member = d.member as HarMember;
            byUuid.set(member.account.uuid, member);
        }
    }
    return [...byUuid.values()];
}

/**
 * Upserts each member's Claude UUID into the "Claude Users" table, matched by email.
 * Rows without an email are skipped since there's nothing to match on.
 */
async function upsertClaudeUuids(): Promise<void> {
    const members = await extractMembers();
    console.log(`Extracted ${members.length} member(s) from HAR.`);

    const existing = await getRecords(TABLE, { fields: ["Email"] });
    const emailToId = new Map<string, string>();
    for (const record of existing) {
        const email = record.fields["Email"] as string | undefined;
        if (email) emailToId.set(email.toLowerCase(), record.id);
    }

    console.log(`Found ${existing.length} existing record(s).`);

    const toCreate: Airtable.FieldSet[] = [];
    const toUpdate: { id: string; fields: Airtable.FieldSet }[] = [];

    for (const member of members) {
        const email = member.account.email_address;
        if (!email) {
            console.warn(`Skipping member with no email: ${member.account.full_name}`);
            continue;
        }

        const fields: Airtable.FieldSet = { "Claude UUID": member.account.uuid };
        const existingId = emailToId.get(email.toLowerCase());

        if (existingId) {
            toUpdate.push({ id: existingId, fields });
        } else {
            toCreate.push({ Email: email, ...fields });
        }
    }

    console.log(`→ ${toCreate.length} to create, ${toUpdate.length} to update.`);

    for (const batch of chunk(toCreate, BATCH_SIZE)) {
        await createRecords(TABLE, batch);
        console.log(`  Created batch of ${batch.length}`);
    }

    for (const batch of chunk(toUpdate, BATCH_SIZE)) {
        await updateRecords(TABLE, batch);
        console.log(`  Updated batch of ${batch.length}`);
    }

    console.log("Done.");
}

await upsertClaudeUuids();
