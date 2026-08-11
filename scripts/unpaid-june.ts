/**
 * Prints Claude Users who have no June 2026 payment recorded.
 * Skips premium (staff) users since they don't pay.
 *
 * Requires AIRTABLE_API_KEY in env.
 */

const BASE_ID = "appRhcPArLOc4OMZ7";
const CLAUDE_USERS_TABLE = "tblx1yrXB4B3bDYe1";
const PAYMENTS_TABLE = "tbl9XfZ2WGjRA2iXs";

const token = process.env.AIRTABLE_API_KEY;
if (!token) {
  console.error("Missing AIRTABLE_API_KEY env var");
  process.exit(1);
}

const headers = {
  Authorization: `Bearer ${token}`,
};

interface AirtableRecord {
  id: string;
  fields: Record<string, unknown>;
}

/**
 * Fetches all records from an Airtable table, handling pagination.
 * @param tableId - The Airtable table ID
 * @param filterFormula - Optional Airtable formula to filter records
 */
async function fetchAllRecords(
  tableId: string,
  filterFormula?: string
): Promise<AirtableRecord[]> {
  const records: AirtableRecord[] = [];
  let offset: string | undefined;

  do {
    const params = new URLSearchParams();
    if (filterFormula) params.set("filterByFormula", filterFormula);
    if (offset) params.set("offset", offset);

    const res = await fetch(
      `https://api.airtable.com/v0/${BASE_ID}/${tableId}?${params}`,
      { headers }
    );

    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Airtable API error (${res.status}): ${err}`);
    }

    const data = (await res.json()) as {
      records: AirtableRecord[];
      offset?: string;
    };

    records.push(...data.records);
    offset = data.offset;
  } while (offset);

  return records;
}

const [users, junePayments] = await Promise.all([
  fetchAllRecords(CLAUDE_USERS_TABLE),
  fetchAllRecords(PAYMENTS_TABLE, `{Month} = "June 2026"`),
]);

// Build set of user record IDs who appear in a June 2026 payment
const paidUserIds = new Set<string>(
  junePayments.flatMap((p) => (p.fields["person"] as string[]) ?? [])
);

const unpaidUsers = users.filter(
  (u) => !u.fields["premium"] && !paidUserIds.has(u.id)
);

if (unpaidUsers.length === 0) {
  console.log("Everyone has a June 2026 payment.");
} else {
  console.log(`Users missing June 2026 payment (${unpaidUsers.length}):\n`);
  for (const user of unpaidUsers) {
    const email = user.fields["Email"] as string;
    const slackId = user.fields["Slack ID"] as string | undefined;
    console.log(`- ${email}${slackId ? ` (Slack: ${slackId})` : ""}`);
  }
}
