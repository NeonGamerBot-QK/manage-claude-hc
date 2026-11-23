/**
 * One-time migration: copies the token pair from the old gitignored creds.json into the
 * "HCB token" Airtable row, and tells you which env vars to set. Safe to re-run; it refuses to
 * overwrite a row that already has tokens unless you pass --force. Delete creds.json afterwards.
 *
 * Usage: bun scripts/migrate-hcb-creds.ts [--force]
 */
import { readStoredTokens, writeStoredTokens } from "../modules/hcbCreds";

const CREDS_PATH = new URL("../creds.json", import.meta.url).pathname;
const force = process.argv.includes("--force");

const file = Bun.file(CREDS_PATH);
if (!(await file.exists())) {
    console.error("No creds.json to migrate — run `bun scripts/hcb-auth.ts` to authorize from scratch.");
    process.exit(1);
}

const legacy = (await file.json()) as { clientId?: string; clientSecret?: string; accessToken?: string; refreshToken?: string };
if (!legacy.accessToken || !legacy.refreshToken) {
    console.error("creds.json has no accessToken/refreshToken — run `bun scripts/hcb-auth.ts` instead.");
    process.exit(1);
}

if (!force && (await readStoredTokens())) {
    console.error('The "HCB token" row already has tokens — pass --force to overwrite them.');
    process.exit(1);
}

await writeStoredTokens({ accessToken: legacy.accessToken, refreshToken: legacy.refreshToken });
console.log('Copied tokens into the "HCB token" Airtable row.');

const missing = [
    ...(process.env.HCB_CLIENT_ID ? [] : [`HCB_CLIENT_ID=${legacy.clientId ?? "<your client id>"}`]),
    ...(legacy.clientSecret && !process.env.HCB_CLIENT_SECRET ? ["HCB_CLIENT_SECRET=<the clientSecret from creds.json>"] : []),
];
if (missing.length > 0) console.log(`Add to .env / your deploy env:\n  ${missing.join("\n  ")}`);
console.log("Then delete creds.json — nothing reads it any more.");
