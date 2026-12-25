/**
 * Hack Club Auth (auth.hackclub.com) login for the dashboard.
 *
 * Flow: /login -> auth.hackclub.com/oauth/authorize -> /oauth/callback (state checked, code
 * exchanged, userinfo fetched) -> in-memory session behind an HttpOnly cookie. Signing in with
 * Hack Club Auth only proves who someone is; the allowlist decides whether they are an admin
 * (everyone else signs in as a member with access to their own billing pages only).
 */
const AUTH_BASE = "https://auth.hackclub.com";
// Exactly the scopes the Hack Club Auth app is registered for; asking for more is rejected as invalid_scope.
const SCOPES = "email profile slack_id";
const SESSION_COOKIE = "dash_session";
const STATE_COOKIE = "dash_oauth_state";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const STATE_TTL_SECONDS = 600;

export interface SessionUser {
  id: string;
  name?: string;
  email?: string;
  slackId?: string;
  /** Set at sign-in: admins get the full dashboard, everyone else the member pages. */
  role: "admin" | "member";
}

export interface AuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  allowedSlackIds: Set<string>;
  allowedEmails: Set<string>;
}

function splitList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/** Reads the auth config from env, or undefined when Hack Club Auth isn't configured. */
export function loadAuthConfig(
  env: Record<string, string | undefined> = process.env,
): AuthConfig | undefined {
  const { HCA_CLIENT_ID, HCA_CLIENT_SECRET } = env;
  if (!HCA_CLIENT_ID || !HCA_CLIENT_SECRET) return undefined;
  return {
    clientId: HCA_CLIENT_ID,
    clientSecret: HCA_CLIENT_SECRET,
    redirectUri: env.HCA_REDIRECT_URI ?? "http://localhost:3100/oauth/callback",
    allowedSlackIds: new Set(splitList(env.DASH_ADMIN_SLACK_IDS)),
    allowedEmails: new Set(
      splitList(env.DASH_ADMIN_EMAILS).map((email) => email.toLowerCase()),
    ),
  };
}

/**
 * True when the dashboard must refuse everyone: it would be serving real data with no way to sign
 * in, and nobody explicitly asked for that with DASH_AUTH=off.
 * @param env - Environment variables.
 * @param useDemoData - Whether only the in-memory demo dataset is being served.
 */
export function isDashboardLocked(
  env: Record<string, string | undefined>,
  useDemoData: boolean,
): boolean {
  return !useDemoData && env.DASH_AUTH !== "off" && !loadAuthConfig(env);
}

/** True if this Hack Club Auth user is on the admin allowlist (by Slack ID or email). */
export function isAllowedAdmin(
  user: Omit<SessionUser, "role">,
  config: Pick<AuthConfig, "allowedSlackIds" | "allowedEmails">,
): boolean {
  if (user.slackId && config.allowedSlackIds.has(user.slackId)) return true;
  return Boolean(
    user.email && config.allowedEmails.has(user.email.toLowerCase()),
  );
}

/** Parses a Cookie header into a name -> value map. */
export function parseCookies(header: string | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator > 0)
      cookies[part.slice(0, separator).trim()] = decodeURIComponent(
        part.slice(separator + 1).trim(),
      );
  }
  return cookies;
}

export function buildCookie(
  name: string,
  value: string,
  maxAgeSeconds: number,
  secure: boolean,
): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

export function randomToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
    "base64url",
  );
}

/** Constant-time string comparison, so a state check can't leak through timing. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index++)
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}

export function page(
  message: string,
  status: number,
  retryHref = "/login",
  retryLabel = "Try signing in again",
): Response {
  const body = `<!doctype html><meta charset="utf-8"><title>Sign in</title><body style="font-family:system-ui;max-width:28rem;margin:6rem auto;padding:0 1rem"><h1>Claude</h1><p>${message}</p><p><a href="${retryHref}">${retryLabel}</a></p>`;
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/** Posts to the token endpoint. Hack Club Auth's docs use a JSON body; fall back to form encoding if refused. */
async function requestToken(
  config: AuthConfig,
  code: string,
): Promise<{ access_token: string }> {
  const fields = {
    grant_type: "authorization_code",
    code,
    redirect_uri: config.redirectUri,
    client_id: config.clientId,
    client_secret: config.clientSecret,
  };
  let response = await fetch(`${AUTH_BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fields),
  });
  if (response.status === 400 || response.status === 415) {
    response = await fetch(`${AUTH_BASE}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields),
    });
  }
  if (!response.ok)
    throw new Error(`Token exchange failed (${response.status})`);
  return (await response.json()) as { access_token: string };
}

/** Loads the signed-in person from /api/v1/me (works without the `openid` scope). */
async function fetchIdentity(
  accessToken: string,
): Promise<Omit<SessionUser, "role"> | undefined> {
  const response = await fetch(`${AUTH_BASE}/api/v1/me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) return undefined;
  const { identity } = (await response.json()) as {
    identity?: {
      id?: string;
      primary_email?: string;
      slack_id?: string;
      first_name?: string;
      last_name?: string;
    };
  };
  if (!identity?.id) return undefined;
  const name =
    [identity.first_name, identity.last_name].filter(Boolean).join(" ") ||
    undefined;
  return {
    id: identity.id,
    name,
    email: identity.primary_email,
    slackId: identity.slack_id,
  };
}

/** OIDC userinfo, used only if /api/v1/me didn't answer. Needs the `openid` scope. */
async function fetchUserinfo(
  accessToken: string,
): Promise<Omit<SessionUser, "role">> {
  const response = await fetch(`${AUTH_BASE}/oauth/userinfo`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok)
    throw new Error(
      `Could not read the profile from Hack Club Auth (userinfo ${response.status}).`,
    );
  const claims = (await response.json()) as {
    sub?: string;
    name?: string;
    email?: string;
    slack_id?: string;
  };
  if (!claims.sub) throw new Error("Userinfo response had no subject.");
  return {
    id: claims.sub,
    name: claims.name,
    email: claims.email,
    slackId: claims.slack_id,
  };
}

async function fetchUser(
  accessToken: string,
): Promise<Omit<SessionUser, "role">> {
  return (await fetchIdentity(accessToken)) ?? fetchUserinfo(accessToken);
}

/** Owns sessions and the three auth routes (/login, /oauth/callback, /logout). */
export class Authenticator {
  private readonly sessions = new Map<
    string,
    { user: SessionUser; expiresAt: number }
  >();

  constructor(private readonly config: AuthConfig) {}

  /** The signed-in user for this request, or undefined. Expired sessions are dropped. */
  getUser(request: Request): SessionUser | undefined {
    const token = parseCookies(request.headers.get("cookie"))[SESSION_COOKIE];
    const session = token ? this.sessions.get(token) : undefined;
    if (!session) return undefined;
    if (session.expiresAt < Date.now()) {
      this.sessions.delete(token!);
      return undefined;
    }
    return session.user;
  }

  private isSecure(): boolean {
    return this.config.redirectUri.startsWith("https://");
  }

  login = (): Response => {
    const state = randomToken();
    const url = new URL(`${AUTH_BASE}/oauth/authorize`);
    url.search = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      response_type: "code",
      scope: SCOPES,
      state,
    }).toString();
    return new Response(null, {
      status: 302,
      headers: {
        Location: url.toString(),
        "Set-Cookie": buildCookie(
          STATE_COOKIE,
          state,
          STATE_TTL_SECONDS,
          this.isSecure(),
        ),
      },
    });
  };

  callback = async (request: Request): Promise<Response> => {
    const params = new URL(request.url).searchParams;
    const expectedState = parseCookies(request.headers.get("cookie"))[
      STATE_COOKIE
    ];
    const state = params.get("state");
    if (!expectedState || !state || !safeEqual(state, expectedState))
      return page("Sign-in expired or was tampered with.", 400);
    if (params.get("error"))
      return page("Hack Club Auth declined the sign-in.", 400);
    const code = params.get("code");
    if (!code) return page("Missing authorization code.", 400);

    try {
      const identity = await fetchUser(
        (await requestToken(this.config, code)).access_token,
      );
      // Anyone with a Hack Club login may sign in; only the allowlist gets admin powers.
      const user: SessionUser = {
        ...identity,
        role: isAllowedAdmin(identity, this.config) ? "admin" : "member",
      };
      const token = randomToken();
      this.sessions.set(token, {
        user,
        expiresAt: Date.now() + SESSION_TTL_MS,
      });
      const headers = new Headers({ Location: "/" });
      headers.append(
        "Set-Cookie",
        buildCookie(
          SESSION_COOKIE,
          token,
          SESSION_TTL_MS / 1000,
          this.isSecure(),
        ),
      );
      headers.append(
        "Set-Cookie",
        buildCookie(STATE_COOKIE, "", 0, this.isSecure()),
      );
      return new Response(null, { status: 302, headers });
    } catch (error) {
      console.error(
        "[dashboard] login failed:",
        error instanceof Error ? error.message : error,
      );
      return page("Couldn't complete sign-in with Hack Club Auth.", 502);
    }
  };

  logout = (request: Request): Response => {
    const token = parseCookies(request.headers.get("cookie"))[SESSION_COOKIE];
    if (token) this.sessions.delete(token);
    return new Response(null, {
      status: 204,
      headers: {
        "Set-Cookie": buildCookie(SESSION_COOKIE, "", 0, this.isSecure()),
      },
    });
  };
}
