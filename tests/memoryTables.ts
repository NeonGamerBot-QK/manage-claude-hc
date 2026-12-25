import type { AutopayTables } from "../modules/autopayStore";

/** In-memory stand-in for the two Airtable tables, including the formulas the store uses. */
export function createMemoryTables(): AutopayTables {
  const tables = new Map<string, Map<string, Record<string, unknown>>>();
  let nextId = 0;
  const rowsOf = (table: string) => {
    if (!tables.has(table)) tables.set(table, new Map());
    return tables.get(table)!;
  };
  return {
    async list(table, formula) {
      const userId = formula.match(/^\{user_id\} = "(.*)"$/)?.[1];
      if (formula === "TRUE()")
        return [...rowsOf(table)].map(([id, fields]) => ({
          id,
          fields: { ...fields },
        }));
      return [...rowsOf(table)]
        .map(([id, fields]) => ({ id, fields: { ...fields } }))
        .filter((row) =>
          userId === undefined
            ? Boolean(row.fields["enabled"] && row.fields["source_org_id"])
            : row.fields["user_id"] === userId,
        );
    },
    async create(table, fields) {
      const id = `rec${++nextId}`;
      rowsOf(table).set(id, { ...fields });
      return id;
    },
    async update(table, id, fields) {
      rowsOf(table).set(id, { ...rowsOf(table).get(id), ...fields });
    },
    async remove(table, id) {
      rowsOf(table).delete(id);
    },
  };
}
