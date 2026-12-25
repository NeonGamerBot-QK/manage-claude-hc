/**
 * Where HCB sends a member after they approve auto-pay. Both addresses are registered on the HCB
 * OAuth app: http://<live host>/auth/hcb in production, http://localhost:3000/auth/hcb locally.
 */
import { HCB_REDIRECT_URI } from "./hcbCreds";

/**
 * Picks the redirect from the dashboard's Hack Club Auth callback, which already names its host.
 * @param env - Environment variables; HCB_DASH_REDIRECT_URI overrides the guess.
 * @returns The redirect URI to send to HCB.
 */
export function resolveHcbRedirectUri(
  env: Record<string, string | undefined> = process.env,
): string {
  if (env.HCB_DASH_REDIRECT_URI) return env.HCB_DASH_REDIRECT_URI;
  const login = env.HCA_REDIRECT_URI
    ? new URL(env.HCA_REDIRECT_URI)
    : undefined;
  if (!login || login.hostname === "localhost") return HCB_REDIRECT_URI;
  // Registered as http; the live site redirects it to https with the query intact.
  return `http://${login.host}/auth/hcb`;
}
