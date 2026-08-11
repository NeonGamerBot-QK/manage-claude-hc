import { getRecords, createRecords, updateRecords } from "../modules/airtable";
import type Airtable from "airtable";

const TABLE = "Claude Users";
const CSV_PATH = new URL("../data.csv", import.meta.url).pathname;
const BATCH_SIZE = 10;

interface UserRow {
    Name: string;
    Email: string;
    Role: string;
    Status: string;
    "Seat Tier": string;
}

/**
 * Minimal CSV line parser that handles double-quoted fields.
 */
function parseCsvLine(line: string): string[] {
    const result: string[] = [];
    let current = "";
    let inQuotes = false;

    for (const char of line) {
        if (char === '"') {
            inQuotes = !inQuotes;
        } else if (char === "," && !inQuotes) {
            result.push(current);
            current = "";
        } else {
            current += char;
        }
    }
    result.push(current);
    return result;
}

/**
 * Parse data.csv into typed UserRow objects.
 * @param path - Absolute path to the CSV file
 */
async function parseCsv(path: string): Promise<UserRow[]> {
    const text = await Bun.file(path).text();
    const lines = text.trim().split("\n");
    const headers = parseCsvLine(lines[0]);

    return lines.slice(1).map(line => {
        const values = parseCsvLine(line);
        const row: Record<string, string> = {};
        headers.forEach((header, i) => {
            row[header] = values[i] ?? "";
        });
        return row as UserRow;
    });
}

/**
 * Split an array into chunks of a given size for batched Airtable requests.
 */
function chunk<T>(arr: T[], size: number): T[][] {
    return Array.from({ length: Math.ceil(arr.length / size) }, (_, i) =>
        arr.slice(i * size, i * size + size)
    );
}

/**
 * Read data.csv and upsert every row into the "Claude Users" Airtable table.
 * Matching is done by Email (case-insensitive). Rows without an email are skipped.
 */
async function upsertUsers(): Promise<void> {
    console.log("Fetching existing records from Airtable…");
    const existing = await getRecords(TABLE, { fields: ["Email"] });

    const emailToId = new Map<string, string>();
    for (const record of existing) {
        const email = record.fields["Email"] as string | undefined;
        if (email) emailToId.set(email.toLowerCase(), record.id);
    }

    console.log(`Found ${existing.length} existing record(s).`);

    const csvRows = await parseCsv(CSV_PATH);
    console.log(`Parsed ${csvRows.length} row(s) from ${CSV_PATH}.`);

    const toCreate: Airtable.FieldSet[] = [];
    const toUpdate: { id: string; fields: Airtable.FieldSet }[] = [];

    for (const row of csvRows) {
        if (!row.Email) {
            console.warn(`Skipping row with no email: Name="${row.Name}"`);
            continue;
        }

        const fields: Airtable.FieldSet = {
            Email: row.Email,
        };

        const existingId = emailToId.get(row.Email.toLowerCase());
        if (existingId) {
            toUpdate.push({ id: existingId, fields });
        } else {
            toCreate.push(fields);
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

await upsertUsers();
