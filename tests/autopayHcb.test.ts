import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { AutopayManager } from "../modules/autopay";
import {
  HcbRefusedError,
  HcbReconnectError,
  MemberHcbClient,
  isFailedTransferStatus,
} from "../modules/autopayHcb";
import { AutopayStore, SecretBox } from "../modules/autopayStore";
import { createMemoryTables } from "./memoryTables";
import { HcbConnector } from "../dashboard/server/hcbConnect";
import { DemoStore } from "../dashboard/server/demoStore";

const USER = "recUser1";
const realFetch = globalThis.fetch;
let calls: { url: string; method: string; auth: string | null; body?: any }[] =
  [];
let responder: (url: string, body: any) => Response;

beforeEach(() => {
  process.env.HCB_CLIENT_ID = "client-id";
  calls = [];
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = String(input);
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({
      url,
      method: init.method ?? "GET",
      auth: new Headers(init.headers).get("authorization"),
      body,
    });
    return responder(url, body);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function newStore() {
  const store = new AutopayStore(createMemoryTables(), new SecretBox("k"));
  await store.saveLogin(USER, {
    accessToken: "old-access",
    refreshToken: "old-refresh",
  });
  return store;
}

describe("MemberHcbClient", () => {
  test("creates a transfer as the member with their token", async () => {
    responder = () =>
      Response.json(
        { id: "xfer1", status: "pending", outgoing_transaction_id: "txn1" },
        { status: 201 },
      );
    const result = await new MemberHcbClient(await newStore()).createTransfer(
      USER,
      {
        fromOrgId: "org_a",
        toOrgSlug: "hq",
        name: "Claude PAY-1",
        amountCents: 800,
      },
    );
    expect(result).toEqual({
      id: "xfer1",
      status: "pending",
      outgoingTransactionId: "txn1",
    });
    expect(calls[0]).toMatchObject({
      method: "POST",
      auth: "Bearer old-access",
      body: {
        to_organization_id: "hq",
        name: "Claude PAY-1",
        amount_cents: 800,
      },
    });
    expect(calls[0]!.url).toEndWith("/organizations/org_a/transfers");
  });

  test("a 401 refreshes once, saves the rotated tokens and retries", async () => {
    responder = (url) => {
      if (url.endsWith("/oauth/token"))
        return Response.json({
          access_token: "new-access",
          refresh_token: "new-refresh",
          expires_in: 7200,
        });
      return calls.filter((call) => call.url.endsWith("/user")).length === 1
        ? new Response("{}", { status: 401 })
        : Response.json({ name: "Ada" });
    };
    const store = await newStore();
    expect(await new MemberHcbClient(store).getUserName(USER)).toBe("Ada");
    expect(await store.getAccount(USER)).toMatchObject({
      accessToken: "new-access",
      refreshToken: "new-refresh",
    });
    expect(calls.at(-1)!.auth).toBe("Bearer new-access");
  });

  test("a failed refresh flags the account and surfaces a reconnect error", async () => {
    responder = (url) =>
      url.endsWith("/oauth/token")
        ? new Response("{}", { status: 400 })
        : new Response("{}", { status: 401 });
    const store = await newStore();
    await expect(
      new MemberHcbClient(store).createTransfer(USER, {
        fromOrgId: "o",
        toOrgSlug: "hq",
        name: "n",
        amountCents: 1,
      }),
    ).rejects.toBeInstanceOf(HcbReconnectError);
    expect((await store.getAccount(USER))!.needsReconnect).toBe(true);
    calls = [];
    await expect(
      new MemberHcbClient(store).listOrgs(USER),
    ).rejects.toBeInstanceOf(HcbReconnectError);
    expect(calls).toHaveLength(0); // doesn't even try with a known-dead login
  });

  test("an HCB refusal carries HCB's message", async () => {
    responder = () =>
      Response.json({ messages: ["Amount exceeds balance"] }, { status: 422 });
    const error = await new MemberHcbClient(await newStore())
      .createTransfer(USER, {
        fromOrgId: "o",
        toOrgSlug: "hq",
        name: "n",
        amountCents: 1,
      })
      .catch((caught) => caught);
    expect(error).toBeInstanceOf(HcbRefusedError);
    expect(error.message).toContain("Amount exceeds balance");
  });

  test("transfer status reads the transaction, treating declined as rejected", async () => {
    const client = new MemberHcbClient(await newStore());
    responder = () => Response.json({ transfer: { status: "completed" } });
    expect(await client.getTransferStatus(USER, "txn1")).toBe("completed");
    responder = () => Response.json({ declined: true });
    expect(await client.getTransferStatus(USER, "txn1")).toBe("rejected");
  });

  test("failed transfer states", () => {
    for (const status of ["rejected", "errored", "Canceled"])
      expect(isFailedTransferStatus(status)).toBe(true);
    for (const status of ["pending", "completed", "in_transit"])
      expect(isFailedTransferStatus(status)).toBe(false);
  });
});

describe("AutopayManager", () => {
  const orgs = [
    { id: "org_hq", name: "HQ", slug: "hq-claude-clearinghouse" },
    { id: "org_a", name: "Zed Club", slug: "zed" },
    { id: "org_b", name: "Alpha Club", slug: "alpha" },
    { id: "org_c", name: "Member Club", slug: "member-only" },
  ];
  beforeEach(() => {
    responder = (url) => {
      if (url.endsWith("/user")) return Response.json({ id: "usr_me" });
      if (url.includes("/user/organizations")) return Response.json(orgs);
      const role = url.includes("org_c") ? "member" : "manager";
      // Someone else being a manager must not count for us.
      return Response.json({
        users: [
          { id: "usr_other", role: "manager" },
          { id: "usr_me", role },
        ],
      });
    };
  });

  test("lists only managed orgs, sorted and never offering the clearinghouse itself", async () => {
    expect(
      (await new AutopayManager(await newStore()).listOrgs(USER)).map(
        (org) => org.slug,
      ),
    ).toEqual(["alpha", "zed"]);
  });

  test("only accepts an org that is really theirs, and saves the choice", async () => {
    const store = await newStore();
    const manager = new AutopayManager(store);
    await expect(
      manager.configure(USER, { sourceOrgId: "org_stranger", enabled: true }),
    ).rejects.toThrow("manager");
    await expect(
      manager.configure(USER, { sourceOrgId: "org_c", enabled: true }),
    ).rejects.toThrow("manager");
    await expect(
      manager.configure(USER, { sourceOrgId: "org_hq", enabled: true }),
    ).rejects.toThrow();
    const status = await manager.configure(USER, {
      sourceOrgId: "org_a",
      // Asking for "off" still turns it on.
      enabled: false,
    });
    expect(status).toMatchObject({
      connected: true,
      enabled: true,
      sourceOrgId: "org_a",
      sourceOrgName: "Zed Club",
    });
  });

  test("disconnecting forgets the login", async () => {
    const store = await newStore();
    await new AutopayManager(store).disconnect(USER);
    expect(await store.getAccount(USER)).toBeUndefined();
  });

  test("the connect URL carries the state and the dashboard redirect", async () => {
    const url = new URL(
      new AutopayManager(await newStore()).buildConnectUrl("abc"),
    );
    expect(url.searchParams.get("state")).toBe("abc");
    expect(url.searchParams.get("client_id")).toBe("client-id");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3000/auth/hcb",
    );
  });
});

describe("HcbConnector", () => {
  const connector = async () =>
    new HcbConnector(
      new AutopayManager(await newStore()),
      new DemoStore(),
      () => ({ id: "h", email: "linus@hackclub.com", role: "member" }),
      false,
    );

  test("connect redirects to HCB and sets a state cookie", async () => {
    const response = await (
      await connector()
    ).connect(new Request("http://localhost:3100/hcb/connect"));
    expect(response.status).toBe(302);
    const state = new URL(response.headers.get("location")!).searchParams.get(
      "state",
    );
    expect(response.headers.get("set-cookie")).toContain(
      `dash_hcb_state=${state}`,
    );
  });

  test("callback refuses a missing or mismatched state before contacting HCB", async () => {
    const handler = await connector();
    expect(
      (
        await handler.callback(
          new Request("http://localhost:3100/auth/hcb?code=c&state=s"),
        )
      ).status,
    ).toBe(400);
    const wrong = await handler.callback(
      new Request("http://localhost:3100/auth/hcb?code=c&state=bad", {
        headers: { cookie: "dash_hcb_state=good" },
      }),
    );
    expect(wrong.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  test("a login with no linked Claude user can't start a connection", async () => {
    const unlinked = new HcbConnector(
      new AutopayManager(await newStore()),
      new DemoStore(),
      () => ({ id: "x", email: "nobody@example.com", role: "member" }),
      false,
    );
    expect(
      (await unlinked.connect(new Request("http://localhost:3100/hcb/connect")))
        .status,
    ).toBe(403);
  });
});
