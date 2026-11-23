/**
 * One-time (or recovery) OAuth setup for the HCB v4 API: prints the authorization URL to
 * open in a browser, then exchanges the resulting `code` for an access/refresh token pair
 * and saves it to the "HCB token" Airtable row. A running bot notices the new tokens on its
 * next 401, so no restart is needed.
 *
 * Needs HCB_CLIENT_ID in the environment (HCB_CLIENT_SECRET too for a confidential app).
 * The redirect URI must exactly match one registered on the app. The browser tab won't
 * actually load (nothing's listening on localhost:3000) — that's expected, just copy the
 * `code` param out of the address bar after the redirect.
 */
import { input } from "@inquirer/prompts";
import { HCB_REDIRECT_URI, buildAuthorizeUrl, exchangeAuthCode, getHcbClient, saveCreds } from "../modules/hcbCreds";

const client = getHcbClient();
if (!client) {
    console.error("No client ID found — set HCB_CLIENT_ID (and HCB_CLIENT_SECRET if the app is confidential) in .env.");
    process.exit(1);
}

console.log(`Open this URL, approve access, then copy the \`code\` param from the ${HCB_REDIRECT_URI} redirect it lands on (the browser tab won't load — that's expected, just read the address bar):\n`);
console.log(buildAuthorizeUrl(client.clientId));
console.log();

const code = await input({ message: "Authorization code:", validate: (value) => value.trim().length > 0 || "Paste the code" });

try {
    const { creds, expiresInSeconds } = await exchangeAuthCode(code.trim(), client);
    await saveCreds(creds);
    console.log(`\nSaved to the "HCB token" Airtable row. The access token expires in ${Math.round(expiresInSeconds / 60)} min — modules/hcb.ts auto-refreshes it and re-saves it.`);
} catch (err) {
    console.error("Token exchange failed:", err instanceof Error ? err.message : err);
    process.exit(1);
}
