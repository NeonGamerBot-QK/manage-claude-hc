import { describe, expect, test } from "bun:test";
import { createApiRoutes } from "../dashboard/server/api";
import {
  Authenticator,
  isAllowedAdmin,
  loadAuthConfig,
  parseCookies,
} from "../dashboard/server/auth";
import { DemoStore } from "../dashboard/server/demoStore";
import { ADMIN_SLACK_ID } from "../modules/config";

const config = loadAuthConfig({
  HCA_CLIENT_ID: "id",
  HCA_CLIENT_SECRET: "secret",
  DASH_ADMIN_SLACK_IDS: "U1, U2",
  DASH_ADMIN_EMAILS: "Boss@Example.com",
})!;

describe("config and allowlist", () => {
  test("is disabled without a client id and secret", () =>
    expect(loadAuthConfig({})).toBeUndefined());
  test("does not make the bot admin's Slack ID a dashboard admin unless listed", () =>
    expect(isAllowedAdmin({ id: "x", slackId: ADMIN_SLACK_ID }, config)).toBe(
      false,
    ));
  test("allows listed Slack IDs and emails (case-insensitive)", () => {
    expect(isAllowedAdmin({ id: "x", slackId: "U2" }, config)).toBe(true);
    expect(isAllowedAdmin({ id: "x", email: "boss@example.com" }, config)).toBe(
      true,
    );
  });
  test("refuses everyone else, including users with no identifiers", () => {
    expect(
      isAllowedAdmin(
        { id: "x", slackId: "U999", email: "rando@example.com" },
        config,
      ),
    ).toBe(false);
    expect(isAllowedAdmin({ id: "x" }, config)).toBe(false);
  });
});

describe("cookies", () => {
  test("parses a cookie header", () =>
    expect(parseCookies("a=1; b=hello%20there")).toEqual({
      a: "1",
      b: "hello there",
    }));
});

describe("login flow", () => {
  const auth = new Authenticator(config);

  test("/login redirects to Hack Club Auth with state, scopes and the callback URL", () => {
    const response = auth.login();
    const url = new URL(response.headers.get("location")!);
    expect(url.origin + url.pathname).toBe(
      "https://auth.hackclub.com/oauth/authorize",
    );
    expect(url.searchParams.get("client_id")).toBe("id");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3100/oauth/callback",
    );
    expect(url.searchParams.get("scope")).toBe("email profile slack_id");
    expect(response.headers.get("set-cookie")).toContain(
      `dash_oauth_state=${url.searchParams.get("state")}`,
    );
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
  });

  test("callback rejects a missing or mismatched state before contacting anyone", async () => {
    const noCookie = await auth.callback(
      new Request("http://localhost:3100/oauth/callback?code=c&state=s"),
    );
    expect(noCookie.status).toBe(400);
    const wrong = await auth.callback(
      new Request("http://localhost:3100/oauth/callback?code=c&state=bad", {
        headers: { cookie: "dash_oauth_state=good" },
      }),
    );
    expect(wrong.status).toBe(400);
  });
});

describe("API guard", () => {
  test("returns 401 without a session and serves requests when a user is present", async () => {
    const store = new DemoStore();
    const locked = createApiRoutes(store, () => undefined);
    const unlocked = createApiRoutes(store, () => ({
      id: "u",
      email: "a@b.co",
      role: "admin" as const,
    }));
    const call = (routes: typeof locked) =>
      (routes["/api/users"].GET as (r: Request) => Promise<Response>)(
        new Request("http://localhost:3100/api/users"),
      );
    expect((await call(locked)).status).toBe(401);
    expect((await call(unlocked)).status).toBe(200);
  });
});
