/**
 * One-time (or recovery) OAuth setup for the HCB v4 API: prints the authorization URL to
 * open in a browser, then exchanges the resulting `code` for an access/refresh token pair
 * and saves it to creds.json (gitignored). A running bot notices the new file on its next
 * 401, so no restart is needed.
 *
 * Needs a client ID — taken from the existing creds.json, or the HCB_CLIENT_ID env var the
 * first time (HCB_CLIENT_SECRET is also picked up if set; required for a confidential app).
 * The redirect URI must exactly match one registered on the app. The browser tab won't
 * actually load (nothing's listening on localhost:3000) — that's expected, just copy the
 * `code` param out of the address bar after the redirect.
 */
import { input } from "@inquirer/prompts";
import { HCB_REDIRECT_URI, buildAuthorizeUrl, exchangeAuthCode, readCredsFile, writeCredsFile } from "../modules/hcbCreds";

const existing = await readCredsFile();
const clientId = existing?.clientId ?? process.env.HCB_CLIENT_ID;
if (!clientId) {
    console.error("No client ID found — put HCB_CLIENT_ID in .env (first run only) or clientId in creds.json.");
    process.exit(1);
}
const clientSecret = existing?.clientSecret ?? process.env.HCB_CLIENT_SECRET;

console.log(`Open this URL, approve access, then copy the \`code\` param from the ${HCB_REDIRECT_URI} redirect it lands on (the browser tab won't load — that's expected, just read the address bar):\n`);
console.log(buildAuthorizeUrl(clientId));
console.log();

const code = await input({ message: "Authorization code:", validate: (value) => value.trim().length > 0 || "Paste the code" });

try {
    const { creds, expiresInSeconds } = await exchangeAuthCode(code.trim(), { clientId, ...(clientSecret ? { clientSecret } : {}) });
    await writeCredsFile(creds);
    console.log(`\nSaved creds.json. The access token expires in ${Math.round(expiresInSeconds / 60)} min — modules/hcb.ts auto-refreshes it and re-saves the file.`);
} catch (err) {
    console.error("Token exchange failed:", err instanceof Error ? err.message : err);
    process.exit(1);
}
