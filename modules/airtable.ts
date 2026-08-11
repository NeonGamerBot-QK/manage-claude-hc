import Airtable from "airtable";

const base = new Airtable({ apiKey: process.env.AIRTABLE_API_KEY }).base(
    process.env.AIRTABLE_BASE!
);

/**
 * Fetch all records from a table, handling Airtable's automatic pagination.
 * @param table - Table name or ID
 * @param opts - Airtable select options (fields, filterByFormula, sort, etc.)
 */
export async function getRecords(
    table: string,
    opts: Airtable.SelectOptions<Airtable.FieldSet> = {}
): Promise<Airtable.Record<Airtable.FieldSet>[]> {
    return base(table).select(opts).all().then(records => [...records]);
}

/**
 * Fetch a single record by ID.
 */
export async function getRecord(
    table: string,
    id: string
): Promise<Airtable.Record<Airtable.FieldSet>> {
    return base(table).find(id);
}

/**
 * Create one or more records. Airtable allows up to 10 per request.
 */
export async function createRecords(
    table: string,
    fields: Airtable.FieldSet[]
): Promise<readonly Airtable.Record<Airtable.FieldSet>[]> {
    return base(table).create(fields.map(f => ({ fields: f })));
}

/**
 * Update records by ID. Merges with existing fields (PATCH semantics).
 */
export async function updateRecords(
    table: string,
    updates: { id: string; fields: Airtable.FieldSet }[]
): Promise<readonly Airtable.Record<Airtable.FieldSet>[]> {
    return base(table).update(updates);
}

/**
 * Delete records by ID.
 */
export async function deleteRecords(
    table: string,
    ids: string[]
): Promise<readonly Airtable.Record<Airtable.FieldSet>[]> {
    return base(table).destroy(ids);
}
