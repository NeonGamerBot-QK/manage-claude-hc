/**
 * HCB OAuth credentials, stored in a gitignored creds.json at the project root:
 *   { "clientId": "...", "clientSecret": "..." (optional), "accessToken": "...", "refreshToken": "..." }
 *
 * Unlike env vars, this file can be rewritten at runtime — so a refreshed token pair
 * survives a restart, and re-running scripts/hcb-auth.ts fixes a live bot without one.
 * On first run with no creds.json, it's seeded from the old HCB_* env vars if they exist.
 */
import { chmod } from "node:fs/promises";

const CREDS_PATH = new URL("../creds.json", import.meta.url).pathname;

export const HCB_BASE = "https://hcb.hackclub.com/api/v4";
// Must exactly match a redirect URI registered on the HCB OAuth app. Nothing listens here —
// the browser tab won't load, you just copy the `code` param out of the address bar.
export const HCB_REDIRECT_URI = "http://localhost:3000/auth/hcb";
const HCB_SCOPE = "read write";

export interface HcbCreds {
    clientId: string;
    clientSecret?: string;
    accessToken: string;
    refreshToken: string;
}

interface TokenResponse {
    access_token: string;
    refresh_token: string;
    expires_in: number;
}

/** Reads creds.json, or returns undefined if it's missing or malformed. */
export async function readCredsFile(): Promise<HcbCreds | undefined> {
    const file = Bun.file(CREDS_PATH);
    if (!(await file.exists())) return undefined;

    try {
        const creds = (await file.json()) as Partial<HcbCreds>;
        if (!creds.clientId || !creds.accessToken || !creds.refreshToken) return undefined;
        return creds as HcbCreds;
    } catch (err) {
        console.error(`[hcb] creds.json is not valid JSON:`, err);
        return undefined;
    }
}

/** Writes creds.json readable by the owner only (0600) — it holds live API tokens. */
export async function writeCredsFile(creds: HcbCreds): Promise<void> {
    await Bun.write(CREDS_PATH, JSON.stringify(creds, null, 2) + "\n");
    // Bun.write's `mode` only applies when it creates the file, so enforce it explicitly.
    await chmod(CREDS_PATH, 0o600);
}

/** Loads creds.json, seeding it from the legacy HCB_* env vars the first time. */
export async function loadCreds(): Promise<HcbCreds | undefined> {
    const fromFile = await readCredsFile();
    if (fromFile) return fromFile;

    const { HCB_CLIENT_ID, HCB_CLIENT_SECRET, HCB_API_TOKEN, HCB_REFRESH_TOKEN } = process.env;
    if (!HCB_CLIENT_ID || !HCB_API_TOKEN || !HCB_REFRESH_TOKEN) return undefined;

    const seeded: HcbCreds = {
        clientId: HCB_CLIENT_ID,
        ...(HCB_CLIENT_SECRET ? { clientSecret: HCB_CLIENT_SECRET } : {}),
        accessToken: HCB_API_TOKEN,
        refreshToken: HCB_REFRESH_TOKEN,
    };
    await writeCredsFile(seeded);
    console.log("[hcb] seeded creds.json from HCB_* env vars — they can be removed from .env now");
    return seeded;
}

/** The URL an admin opens to approve the bot's access to HCB. */
export function buildAuthorizeUrl(clientId: string): string {
    const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: HCB_REDIRECT_URI,
        response_type: "code",
        scope: HCB_SCOPE,
    });
    return `${HCB_BASE}/oauth/authorize?${params}`;
}

async function requestTokens(body: Record<string, string>): Promise<TokenResponse> {
    const res = await fetch(`${HCB_BASE}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`HCB token request failed (${res.status}): ${await res.text()}`);
    return (await res.json()) as TokenResponse;
}

/** Exchanges a refresh token for a new pair. Throws if HCB rejects it (revoked/expired). */
export async function refreshCreds(creds: HcbCreds): Promise<HcbCreds> {
    const tokens = await requestTokens({
        grant_type: "refresh_token",
        refresh_token: creds.refreshToken,
        client_id: creds.clientId,
        ...(creds.clientSecret ? { client_secret: creds.clientSecret } : {}),
    });
    return { ...creds, accessToken: tokens.access_token, refreshToken: tokens.refresh_token };
}

/** Exchanges the one-time `code` from the authorize redirect for a fresh token pair. */
export async function exchangeAuthCode(
    code: string,
    client: { clientId: string; clientSecret?: string }
): Promise<{ creds: HcbCreds; expiresInSeconds: number }> {
    const tokens = await requestTokens({
        grant_type: "authorization_code",
        code,
        client_id: client.clientId,
        redirect_uri: HCB_REDIRECT_URI,
        ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
    });
    return {
        creds: { ...client, accessToken: tokens.access_token, refreshToken: tokens.refresh_token },
        expiresInSeconds: tokens.expires_in,
    };
}
