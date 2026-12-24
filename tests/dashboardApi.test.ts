import { describe, expect, test } from "bun:test";
import {
  createApiRoutes,
  isSameOrigin,
  parseNewInvite,
  parsePaymentPatch,
  parseSlackQuery,
  parseUserPatch,
  ValidationError,
} from "../dashboard/server/api";
import { fuzzyFilterSlackUsers } from "../modules/slackDirectory";
import { DemoStore } from "../dashboard/server/demoStore";

type RouteHandler = (
  request: Request & { params: Record<string, string> },
) => Promise<Response>;

/** Calls a route handler the way Bun.serve would, attaching URL params to the request. */
function call(
  routes: ReturnType<typeof createApiRoutes>,
  path: keyof ReturnType<typeof createApiRoutes>,
  method: string,
  params: Record<string, string> = {},
  body?: unknown,
  origin?: string,
) {
  const handler = (routes[path] as Record<string, RouteHandler>)[method]!;
  const request = new Request("http://localhost:3100/api/test", {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(origin ? { Origin: origin } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as Request & { params: Record<string, string> };
  request.params = params;
  return handler(request);
}

describe("input validation", () => {
  test("rejects an empty user patch", () =>
    expect(() => parseUserPatch({})).toThrow(ValidationError));
  test("rejects a malformed Slack ID", () =>
    expect(() => parseUserPatch({ slackId: "nope" })).toThrow(ValidationError));
  test("allows clearing a Slack ID", () =>
    expect(parseUserPatch({ slackId: "" }).slackId).toBe(""));
  test("rejects non-boolean flags", () =>
    expect(() => parsePaymentPatch({ paid: "yes" })).toThrow(ValidationError));
  test("rejects bad payment dates", () =>
    expect(() => parsePaymentPatch({ paymentDate: "11/22/2026" })).toThrow(
      ValidationError,
    ));
  test("requires an email and org for invites", () => {
    expect(() => parseNewInvite({ email: "a@b.co" })).toThrow(ValidationError);
    expect(parseNewInvite({ email: "a@b.co", orgId: "org1" })).toEqual({
      email: "a@b.co",
      orgId: "org1",
      premium: false,
    });
  });
});

describe("cross-origin guard", () => {
  test("allows same origin and origin-less requests", () => {
    expect(
      isSameOrigin(
        new Request("http://localhost:3100/x", {
          headers: { Origin: "http://localhost:3100" },
        }),
      ),
    ).toBe(true);
    expect(isSameOrigin(new Request("http://localhost:3100/x"))).toBe(true);
  });
  test("refuses other origins", () => {
    expect(
      isSameOrigin(
        new Request("http://localhost:3100/x", {
          headers: { Origin: "https://evil.example" },
        }),
      ),
    ).toBe(false);
  });
});

describe("API against the demo store", () => {
  test("lists users and refuses cross-origin writes", async () => {
    const routes = createApiRoutes(new DemoStore());
    const users = (await (await call(routes, "/api/users", "GET")).json()) as {
      id: string;
    }[];
    expect(users.length).toBeGreaterThan(0);

    const blocked = await call(
      routes,
      "/api/users/:id",
      "PATCH",
      { id: users[0]!.id },
      { premium: true },
      "https://evil.example",
    );
    expect(blocked.status).toBe(403);
  });

  test("toggles premium and reflects it in the seat price", async () => {
    const routes = createApiRoutes(new DemoStore());
    const response = await call(
      routes,
      "/api/users/:id",
      "PATCH",
      { id: "usr1" },
      { premium: true },
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as { monthlyUsd: number }).monthlyUsd).toBe(
      40,
    );
  });

  test("returns 400 for invalid bodies and 500 for unknown records", async () => {
    const routes = createApiRoutes(new DemoStore());
    expect(
      (await call(routes, "/api/users/:id", "PATCH", { id: "usr1" }, {}))
        .status,
    ).toBe(400);
    expect(
      (
        await call(
          routes,
          "/api/users/:id",
          "PATCH",
          { id: "ghost99" },
          { premium: true },
        )
      ).status,
    ).toBe(500);
  });

  test("marking a payment paid moves the overview numbers", async () => {
    const store = new DemoStore();
    const routes = createApiRoutes(store);
    const before = await store.getOverview();
    const unpaid = (await store.listPayments()).find(
      (payment) => !payment.paid && payment.month === before.stats.month,
    )!;

    await call(
      routes,
      "/api/payments/:id",
      "PATCH",
      { id: unpaid.id },
      { paid: true },
    );
    const after = await store.getOverview();
    expect(after.stats.seatsPaid).toBe(before.stats.seatsPaid + 1);
  });

  test("creates and cancels an invite", async () => {
    const store = new DemoStore();
    const routes = createApiRoutes(store);
    const created = await call(
      routes,
      "/api/invites",
      "POST",
      {},
      { email: "new@example.com", orgId: "org1", premium: true },
    );
    expect(created.status).toBe(201);
    const invites = await store.listInvites();
    const invite = invites.find((row) => row.email === "new@example.com")!;
    expect(invite.amountUsd).toBe(40);
    expect(
      (
        await call(routes, "/api/invites/:id", "DELETE", {
          id: invite.paymentRecordId,
        })
      ).status,
    ).toBe(204);
  });
});

describe("person preview", () => {
  test("returns only that person's last six months, newest first, without admin fields", async () => {
    const routes = createApiRoutes(new DemoStore());
    const response = await call(routes, "/api/preview/:id", "GET", {
      id: "usr1",
    });
    expect(response.status).toBe(200);
    const view = (await response.json()) as {
      email: string;
      entries: { month: string }[];
    };
    expect(view.email).toBe("linus@hackclub.com");
    expect(view.entries.length).toBeLessThanOrEqual(6);
    expect(view.entries.length).toBeGreaterThan(0);
    expect(Object.keys(view.entries[0]!)).not.toContain("personEmail");
  });
  test("unknown people are an error, not an empty page", async () => {
    const routes = createApiRoutes(new DemoStore());
    expect(
      (await call(routes, "/api/preview/:id", "GET", { id: "ghost99" })).status,
    ).toBe(500);
  });
});

describe("Slack user search", () => {
  const members = [
    {
      id: "U1",
      name: "Joaquin Schere",
      displayName: "guac",
      email: "joaquin@hackclub.com",
    },
    {
      id: "U2",
      name: "José Álvarez",
      displayName: "jose",
      email: "jose@example.com",
    },
    {
      id: "U3",
      name: "Amber Lee",
      displayName: "amber",
      email: "amber@hackclub.com",
    },
  ];

  test("matches by display name", () =>
    expect(fuzzyFilterSlackUsers(members, "guac")[0]?.id).toBe("U1"));
  test("matches by email and ignores accents", () => {
    expect(fuzzyFilterSlackUsers(members, "amber@hack")[0]?.id).toBe("U3");
    expect(fuzzyFilterSlackUsers(members, "jose alvarez")[0]?.id).toBe("U2");
  });
  test("requires every token to match", () =>
    expect(fuzzyFilterSlackUsers(members, "amber schere")).toEqual([]));
  test("tolerates skipped letters on longer tokens", () =>
    expect(fuzzyFilterSlackUsers(members, "jqn")[0]?.id).toBe("U1"));
  test("returns nothing for an empty query", () =>
    expect(fuzzyFilterSlackUsers(members, "  ")).toEqual([]));
  test("the API route searches the demo store", async () => {
    const routes = createApiRoutes(new DemoStore());
    const handler = (
      routes["/api/slack/users"] as Record<string, RouteHandler>
    )["GET"]!;
    const request = Object.assign(
      new Request("http://localhost:3100/api/slack/users?q=amber"),
      { params: {} },
    );
    const body = (await (await handler(request)).json()) as { id: string }[];
    expect(body.map((member) => member.id)).toEqual(["U0DEMO002"]);
  });
  test("rejects overlong queries", () =>
    expect(() => parseSlackQuery("x".repeat(101))).toThrow(ValidationError));
});

describe("members vs admins", () => {
  const member = {
    id: "hca1",
    email: "Linus@hackclub.com",
    role: "member" as const,
  };
  const get = (
    routes: ReturnType<typeof createApiRoutes>,
    path: keyof ReturnType<typeof createApiRoutes>,
  ) => call(routes, path, "GET");

  test("members are refused every admin route but may read their own pages", async () => {
    const routes = createApiRoutes(new DemoStore(), () => member);
    for (const path of [
      "/api/overview",
      "/api/users",
      "/api/payments",
      "/api/invites",
      "/api/orgs",
      "/api/status",
    ] as const) {
      expect((await get(routes, path)).status).toBe(403);
    }
    expect(
      (
        await call(
          routes,
          "/api/users/:id",
          "PATCH",
          { id: "usr1" },
          { premium: true },
        )
      ).status,
    ).toBe(403);
    expect(
      (await call(routes, "/api/preview/:id", "GET", { id: "usr2" })).status,
    ).toBe(403);
    for (const path of [
      "/api/me",
      "/api/self",
      "/api/stats",
      "/api/public-status",
      "/api/autopay",
    ] as const) {
      expect((await get(routes, path)).status).toBe(200);
    }
  });

  test("/api/self returns only the caller's own history, matched by email (case-insensitive)", async () => {
    const routes = createApiRoutes(new DemoStore(), () => member);
    const view = (await (await get(routes, "/api/self")).json()) as {
      linked: boolean;
      person: { email: string; entries: object[] };
    };
    expect(view.linked).toBe(true);
    expect(view.person.email).toBe("linus@hackclub.com");
    expect(view.person.entries.length).toBeGreaterThan(0);
  });

  test("a login that matches no Claude user is reported as unlinked, not as someone else", async () => {
    const routes = createApiRoutes(new DemoStore(), () => ({
      id: "x",
      email: "nobody@example.com",
      role: "member",
    }));
    expect(
      ((await (await get(routes, "/api/self")).json()) as { linked: boolean })
        .linked,
    ).toBe(false);
  });

  test("Slack ID beats email when both could match", async () => {
    const store = new DemoStore();
    // usr0 has Slack ID U000ABCD; the email belongs to usr1.
    expect(
      await store.findUserId({
        slackId: "U000ABCD",
        email: "linus@hackclub.com",
      }),
    ).toBe("usr0");
    expect(
      await store.findUserId({ slackId: "UNOPE", email: "linus@hackclub.com" }),
    ).toBe("usr1");
  });

  test("public stats carry no emails or per-person details", async () => {
    const routes = createApiRoutes(new DemoStore(), () => member);
    const text = await (await get(routes, "/api/stats")).text();
    expect(text).not.toContain("@");
    expect(text).toContain("seatsPaid");
  });

  test("public status hides the configuration table", async () => {
    const routes = createApiRoutes(new DemoStore(), () => member);
    expect(
      Object.keys(
        (await (await get(routes, "/api/public-status")).json()) as object,
      ),
    ).not.toContain("config");
  });

  test("auto-pay reports unavailable (not an error) when the server isn't configured", async () => {
    const routes = createApiRoutes(new DemoStore(), () => member);
    expect(
      (
        (await (await get(routes, "/api/autopay")).json()) as {
          available: boolean;
        }
      ).available,
    ).toBe(false);
    expect(
      (
        await call(
          routes,
          "/api/autopay",
          "PUT",
          {},
          { sourceOrgId: "org_abc", enabled: true },
        )
      ).status,
    ).toBe(400);
  });

  test("auto-pay routes act on the caller's own record and validate input", async () => {
    const saved: unknown[] = [];
    const service = {
      getStatus: async (userId: string) => ({
        available: true,
        connected: true,
        enabled: false,
        needsReconnect: false,
        failuresThisMonth: 0,
        maxFailures: 3,
        attempts: [],
        sourceOrgId: userId,
      }),
      listOrgs: async () => [],
      configure: async (userId: string, input: unknown) => {
        saved.push([userId, input]);
        return service.getStatus(userId);
      },
      disconnect: async () => {},
    };
    const routes = createApiRoutes(new DemoStore(), () => member, service);
    expect(
      (
        await call(
          routes,
          "/api/autopay",
          "PUT",
          {},
          { sourceOrgId: "org_abc", enabled: true },
        )
      ).status,
    ).toBe(200);
    expect(saved).toEqual([
      ["usr1", { sourceOrgId: "org_abc", enabled: true }],
    ]);
    expect(
      (
        await call(
          routes,
          "/api/autopay",
          "PUT",
          {},
          { sourceOrgId: "../etc", enabled: true },
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await call(
          routes,
          "/api/autopay",
          "PUT",
          {},
          { sourceOrgId: "org_abc" },
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await call(
          routes,
          "/api/autopay",
          "PUT",
          {},
          { sourceOrgId: "org_abc", enabled: true },
          "https://evil.example",
        )
      ).status,
    ).toBe(403);
  });

  test("an unlinked member can't configure auto-pay", async () => {
    const routes = createApiRoutes(
      new DemoStore(),
      () => ({ id: "x", email: "nobody@example.com", role: "member" }),
      {
        getStatus: async () => {
          throw new Error("should not be reached");
        },
        listOrgs: async () => [],
        configure: async () => {
          throw new Error("nope");
        },
        disconnect: async () => {},
      },
    );
    expect((await get(routes, "/api/autopay")).status).toBe(400);
  });
});
