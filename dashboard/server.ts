/**
 * Admin dashboard server. Run with `bun run dash` (hot reload). Sign-in is Hack Club Auth
 * (see server/auth.ts); the page shell is public but every /api route needs a session. Anyone with a
 * Hack Club login can sign in; only the admin allowlist sees the admin pages. Uses the real Airtable base when AIRTABLE_API_KEY + AIRTABLE_BASE are set (and
 * DASH_DEMO isn't), otherwise an in-memory demo dataset so the UI is explorable out of the box.
 */
import index from "./index.html";
import { createApiRoutes } from "./server/api";
import { AutopayManager, createAutopayStoreFromEnv } from "../modules/autopay";
import { resolveHcbRedirectUri } from "../modules/hcbRedirect";
import { buildDevPreview, forceDevPull, isDevMode } from "./server/devPreview";
import { isSameOrigin } from "./server/api";
import { LongTermService } from "./server/longTerm";
import { LongTermStore } from "../modules/longTerm";
import { MemberHcbClient } from "../modules/autopayHcb";
import { isInsufficientFunds, reportShortfall } from "../modules/shortfall";
import {
  Authenticator,
  isDashboardLocked,
  loadAuthConfig,
  page,
  type SessionUser,
} from "./server/auth";
import { HcbConnector } from "./server/hcbConnect";
import { DemoAutopay } from "./server/demoAutopay";
import { DemoStore } from "./server/demoStore";
import type { DashboardStore } from "./types";

const PORT = Number(process.env.DASH_PORT ?? 3100);
const useDemoData =
  process.env.DASH_DEMO === "1" ||
  !process.env.AIRTABLE_API_KEY ||
  !process.env.AIRTABLE_BASE;

/** Loads the Airtable store lazily: importing it eagerly would build an Airtable client without credentials. */
async function createStore(): Promise<DashboardStore> {
  if (useDemoData) {
    console.log(
      "[dashboard] No Airtable credentials (or DASH_DEMO=1) — serving in-memory demo data.",
    );
    return new DemoStore();
  }
  const { AirtableStore } = await import("./server/airtableStore");
  console.log(
    "[dashboard] Connected to the live Airtable base — edits are real.",
  );
  return new AirtableStore();
}

const store = await createStore();

const authConfig =
  process.env.DASH_AUTH === "off" ? undefined : loadAuthConfig();
const authenticator = authConfig ? new Authenticator(authConfig) : undefined;
// Fails closed, without taking down the Slack bot that shares this process (see start.ts).
const isLocked = isDashboardLocked(process.env, useDemoData);
console.log(
  authenticator
    ? "[dashboard] Hack Club Auth login enabled."
    : isLocked
      ? "[dashboard] ERROR: login isn't configured, so every request is refused. Set HCA_CLIENT_ID and HCA_CLIENT_SECRET (or DASH_AUTH=off for local use only)."
      : "[dashboard] WARNING: auth is OFF — anyone who can reach this port is an admin.",
);

// Member auto-pay needs HCB_CLIENT_ID, HCB_CLIENT_SECRET and AUTOPAY_ENCRYPTION_KEY; without them the page just says it's unavailable.
// Demo mode swaps in a fake so the whole flow can be clicked through with no HCB.
const demoAutopay = useDemoData ? new DemoAutopay() : undefined;
const autopayStore = useDemoData ? undefined : createAutopayStoreFromEnv();
const autopay =
  demoAutopay ?? (autopayStore && new AutopayManager(autopayStore));
console.log(
  autopay
    ? `[dashboard] Member auto-pay enabled${demoAutopay ? " (demo, no real HCB)" : ""}.`
    : "[dashboard] Member auto-pay is off (set AUTOPAY_ENCRYPTION_KEY and HCB_CLIENT_ID to enable it).",
);

// With auth off and demo data, DASH_DEMO_AS=<email> signs everyone in as that person (role from DASH_DEMO_ROLE, default member).
const demoUser: SessionUser | undefined =
  useDemoData && !authenticator && process.env.DASH_DEMO_AS
    ? {
        id: "demo",
        email: process.env.DASH_DEMO_AS,
        role: process.env.DASH_DEMO_ROLE === "admin" ? "admin" : "member",
      }
    : undefined;
// Without getUser the API treats everyone as the local admin, so a locked dashboard needs one.
const getUser = authenticator
  ? (request: Request) => authenticator.getUser(request)
  : isLocked
    ? () => undefined
    : demoUser && (() => demoUser);
const hcbConnector =
  autopayStore && autopay instanceof AutopayManager
    ? new HcbConnector(
        autopay,
        store,
        getUser,
        authConfig?.redirectUri.startsWith("https://") ?? false,
      )
    : undefined;
const demoConnect = async (request: Request) => {
  const userId =
    demoUser && (await store.findUserId({ email: demoUser.email }));
  if (!userId || !demoAutopay)
    return new Response(null, {
      status: 302,
      headers: { Location: "/#/autopay" },
    });
  demoAutopay.connect(userId);
  return new Response(null, {
    status: 302,
    headers: { Location: "/#/autopay" },
  });
};

// With auth off these routes still exist but just send you home, so links to /login never 404.
const goHome = () =>
  new Response(null, { status: 302, headers: { Location: "/" } });
// The app sends signed-out visitors to /login, so going home while locked would loop forever.
const explainLock = () =>
  page("Sign-in isn't set up on this server.", 503, "/", "Retry");
const authRoutes = {
  "/login": {
    GET: authenticator?.login ?? (isLocked ? explainLock : goHome),
  },
  "/oauth/callback": { GET: authenticator?.callback ?? goHome },
  "/logout": {
    POST: authenticator?.logout ?? (() => new Response(null, { status: 204 })),
  },
  "/hcb/connect": {
    GET: hcbConnector?.connect ?? (demoAutopay ? demoConnect : goHome),
  },
  "/auth/hcb": { GET: hcbConnector?.callback ?? goHome },
};

const devMode = isDevMode() && !useDemoData;
const devRoutes = {
  "/api/dev": { GET: () => Response.json({ enabled: devMode }) },
  "/api/dev/preview": {
    GET: async (request: Request) => {
      const user = devMode ? getUser?.(request) : undefined;
      if (!user) return Response.json({ error: "Not found." }, { status: 404 });
      try {
        const userId = await store.findUserId({
          email: user.email,
          slackId: user.slackId,
        });
        if (!userId) throw new Error("No Claude user is linked to your login.");
        const [{ getAutopayTarget }, { getHqDonationLink }] = await Promise.all(
          [import("../modules/billing"), import("../modules/hcb")],
        );
        return Response.json(
          buildDevPreview(
            userId,
            // Dry run: never creates the month's Payments record.
            await getAutopayTarget(userId, true),
            await autopay?.getStatus(userId),
            await getHqDonationLink(),
          ),
        );
      } catch (error) {
        return Response.json(
          { error: error instanceof Error ? error.message : String(error) },
          { status: 500 },
        );
      }
    },
  },
};

/** Forces one real pull for whoever is signed in. Dev mode only, and only from this page. */
const forcePull = async (request: Request): Promise<Response> => {
  const user = devMode ? getUser?.(request) : undefined;
  if (!user || !autopayStore || !isSameOrigin(request))
    return Response.json({ error: "Not found." }, { status: 404 });
  let userId: string | undefined;
  try {
    userId = await store.findUserId({
      email: user.email,
      slackId: user.slackId,
    });
    if (!userId) throw new Error("No Claude user is linked to your login.");
    const { getAutopayTarget } = await import("../modules/billing");
    return Response.json(
      await forceDevPull(
        { store: autopayStore, hcb: new MemberHcbClient(autopayStore) },
        userId,
        await getAutopayTarget(userId, true),
      ),
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    // Same follow-up the scheduled cycle does, so it can be tried out from here.
    if (userId && isInsufficientFunds(detail))
      await reportShortfall({ userId, email: user.email ?? userId, detail });
    return Response.json({ error: detail }, { status: 500 });
  }
};

const longTerm = useDemoData
  ? undefined
  : new LongTermService(
      new LongTermStore(),
      async (userId) => {
        const { getRecord } = await import("../modules/airtable");
        const record = await getRecord(
          process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users",
          userId,
        );
        return {
          email: record.fields["Email"] as string,
          premium: Boolean(record.fields["premium"]),
          deactivated: Boolean(record.fields["account deactivated"]),
        };
      },
      async () => (await import("../modules/hcb")).getHqDonationLink(),
    );

const server = Bun.serve({
  port: PORT,
  // Bun closes a connection after 10s of silence by default; cold Airtable/HCB loads can exceed that.
  idleTimeout: 120,
  // Host defaults to loopback; set DASH_HOST=0.0.0.0 only behind auth (e.g. in a container).
  hostname: process.env.DASH_HOST ?? "127.0.0.1",
  routes: {
    ...createApiRoutes(store, getUser, autopay, longTerm),
    ...authRoutes,
    ...devRoutes,
    "/api/dev/pull": { POST: forcePull },
    "/*": index,
  },
  development: process.env.NODE_ENV !== "production",
});

console.log(`[dashboard] http://${server.hostname}:${server.port}`);

// Locally the registered HCB callback is on port 3000, so pass it on to the dashboard. Cookies are
// shared across localhost ports, so the sign-in and state cookies still arrive.
const hcbRedirect = new URL(resolveHcbRedirectUri());
if (
  autopayStore &&
  hcbRedirect.hostname === "localhost" &&
  Number(hcbRedirect.port) !== PORT
) {
  try {
    Bun.serve({
      port: Number(hcbRedirect.port),
      hostname: "127.0.0.1",
      fetch: (request) =>
        Response.redirect(
          `http://localhost:${PORT}/auth/hcb${new URL(request.url).search}`,
        ),
    });
  } catch (error) {
    console.warn(
      `[dashboard] Port ${hcbRedirect.port} is busy, so connecting HCB won't finish locally:`,
      error,
    );
  }
}
