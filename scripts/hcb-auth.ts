/**
 * One-time OAuth setup for the HCB v4 API: prints the authorization URL to open in a
 * browser, then exchanges the resulting `code` for an access/refresh token pair to paste
 * into .env (HCB_API_TOKEN / HCB_REFRESH_TOKEN). No client secret needed — this assumes
 * HCB_CLIENT_ID is a non-confidential ("public") Doorkeeper app.
 */
import { input } from "@inquirer/prompts";

const HCB_BASE = "https://hcb.hackclub.com/api/v4";
const REDIRECT_URI = "hcb://";
const SCOPE = "read write";

const clientId = process.env.HCB_CLIENT_ID;
if (!clientId) {
    console.error("Set HCB_CLIENT_ID in .env first.");
    process.exit(1);
}

const authUrl = `${HCB_BASE}/oauth/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&response_type=code&scope=${encodeURIComponent(SCOPE)}`;

console.log("Open this URL, approve access, then copy the `code` param from the hcb:// redirect it lands on (the browser tab won't load — that's expected, just read the address bar):\n");
console.log(authUrl);
console.log();

const code = await input({ message: "Authorization code:", validate: (v) => v.trim().length > 0 || "Paste the code" });

const res = await fetch(`${HCB_BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
        grant_type: "authorization_code",
        code: code.trim(),
        client_id: clientId,
        redirect_uri: REDIRECT_URI,
    }),
});

if (!res.ok) {
    console.error(`Token exchange failed (${res.status}):`, await res.text());
    process.exit(1);
}

const tokens = (await res.json()) as { access_token: string; refresh_token: string; expires_in: number };
console.log("\nSuccess — paste these into .env:\n");
console.log(`HCB_API_TOKEN=${tokens.access_token}`);
console.log(`HCB_REFRESH_TOKEN=${tokens.refresh_token}`);
console.log(`\n(access token expires in ${Math.round(tokens.expires_in / 60)} min — modules/hcb.ts auto-refreshes after that using the refresh token)`);
