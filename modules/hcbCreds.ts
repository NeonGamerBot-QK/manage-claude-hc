/**
 * HCB OAuth credentials. The rotating token pair lives in the single row of the "HCB token"
 * Airtable table (fields: access_token, refr_token, time = a computed last-modified field Airtable fills in itself), so a refreshed pair
 * survives restarts and is shared by every process (bot, scripts, dashboard) without a file.
 * The OAuth app's client ID/secret are static, so they come from the environment instead:
 *   HCB_CLIENT_ID (required), HCB_CLIENT_SECRET (only for a confidential app).
 */
import { createRecords, getRecords, updateRecords } from "./airtable";
import { SecretBox } from "./autopayStore";

const HCB_TOKEN_TABLE = process.env.AIRTABLE_HCB_TOKEN_TABLE ?? "HCB token";

export const HCB_BASE = "https://hcb.hackclub.com/api/v4";
// Marks a sealed value, so rows saved in plain text before encryption still load.
const SEALED_PREFIX = "enc:v1:";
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

/** The OAuth app's client ID/secret from the environment, or undefined if no client ID is set. */
export function getHcbClient():
  | { clientId: string; clientSecret?: string }
  | undefined {
  const { HCB_CLIENT_ID, HCB_CLIENT_SECRET } = process.env;
  if (!HCB_CLIENT_ID) return undefined;
  return {
    clientId: HCB_CLIENT_ID,
    ...(HCB_CLIENT_SECRET ? { clientSecret: HCB_CLIENT_SECRET } : {}),
  };
}

/**
 * Encrypts a token for storage. Without a passphrase it is stored as is.
 * @param token - The plain token.
 * @param passphrase - Normally AUTOPAY_ENCRYPTION_KEY.
 */
export async function sealToken(
  token: string,
  passphrase = process.env.AUTOPAY_ENCRYPTION_KEY,
): Promise<string> {
  if (!passphrase) return token;
  return SEALED_PREFIX + (await new SecretBox(passphrase).seal(token));
}

/**
 * Reverses sealToken. Plain values pass through and are sealed on their next save.
 * @throws if the value is encrypted and the passphrase is missing or wrong.
 */
export async function openToken(
  stored: string,
  passphrase = process.env.AUTOPAY_ENCRYPTION_KEY,
): Promise<string> {
  if (!stored.startsWith(SEALED_PREFIX)) return stored;
  if (!passphrase)
    throw new Error(
      "The stored HCB token is encrypted: set AUTOPAY_ENCRYPTION_KEY.",
    );
  return new SecretBox(passphrase).open(stored.slice(SEALED_PREFIX.length));
}

/** Reads the token pair from Airtable's "HCB token" row, or undefined if the row is missing/incomplete. */
export async function readStoredTokens(): Promise<
  { accessToken: string; refreshToken: string } | undefined
> {
  const [row] = await getRecords(HCB_TOKEN_TABLE, { maxRecords: 1 });
  const accessToken = row?.fields["access_token"] as string | undefined;
  const refreshToken = row?.fields["refr_token"] as string | undefined;
  return accessToken && refreshToken
    ? {
        accessToken: await openToken(accessToken),
        refreshToken: await openToken(refreshToken),
      }
    : undefined;
}

/** Saves a token pair to the "HCB token" row, creating it on first use. Never writes `time`: it's computed. */
export async function writeStoredTokens(tokens: {
  accessToken: string;
  refreshToken: string;
}): Promise<void> {
  const fields = {
    access_token: await sealToken(tokens.accessToken),
    refr_token: await sealToken(tokens.refreshToken),
  };
  const [row] = await getRecords(HCB_TOKEN_TABLE, { maxRecords: 1 });
  if (row) await updateRecords(HCB_TOKEN_TABLE, [{ id: row.id, fields }]);
  else await createRecords(HCB_TOKEN_TABLE, [fields]);
}

/** Reads the stored token pair and combines it with the env client. Undefined if either half is missing. */
export async function loadCreds(): Promise<HcbCreds | undefined> {
  const client = getHcbClient();
  if (!client) return undefined;
  const tokens = await readStoredTokens();
  return tokens ? { ...client, ...tokens } : undefined;
}

/** Persists the token half of the creds (the client half lives in env). */
export async function saveCreds(creds: HcbCreds): Promise<void> {
  await writeStoredTokens(creds);
}

/** The URL someone opens to approve access to HCB. Defaults to the admin's copy-the-code redirect. */
export function buildAuthorizeUrl(
  clientId: string,
  redirectUri = HCB_REDIRECT_URI,
  state?: string,
): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: HCB_SCOPE,
    ...(state ? { state } : {}),
  });
  return `${HCB_BASE}/oauth/authorize?${params}`;
}

async function requestTokens(
  body: Record<string, string>,
): Promise<TokenResponse> {
  const res = await fetch(`${HCB_BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok)
    throw new Error(
      `HCB token request failed (${res.status}): ${await res.text()}`,
    );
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
  return {
    ...creds,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
  };
}

/** Exchanges the one-time `code` from the authorize redirect for a fresh token pair. */
export async function exchangeAuthCode(
  code: string,
  client: { clientId: string; clientSecret?: string },
  redirectUri = HCB_REDIRECT_URI,
): Promise<{ creds: HcbCreds; expiresInSeconds: number }> {
  const tokens = await requestTokens({
    grant_type: "authorization_code",
    code,
    client_id: client.clientId,
    redirect_uri: redirectUri,
    ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
  });
  return {
    creds: {
      ...client,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
    },
    expiresInSeconds: tokens.expires_in,
  };
}
