/**
 * Admin dashboard server. Run with `bun run dash` (hot reload). Sign-in is Hack Club Auth
 * (see server/auth.ts); the page shell is public but every /api route needs a session. Anyone with a
 * Hack Club login can sign in; only the admin allowlist sees the admin pages. Uses the real Airtable base when AIRTABLE_API_KEY + AIRTABLE_BASE are set (and
 * DASH_DEMO isn't), otherwise an in-memory demo dataset so the UI is explorable out of the box.
 */
import index from "./index.html";
import { createApiRoutes } from "./server/api";
import { AutopayManager, createAutopayStoreFromEnv } from "../modules/autopay";
import { Authenticator, loadAuthConfig, type SessionUser } from "./server/auth";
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
console.log(
  authenticator
    ? "[dashboard] Hack Club Auth login enabled."
    : "[dashboard] WARNING: auth is OFF (DASH_AUTH=off or no HCA_CLIENT_ID/HCA_CLIENT_SECRET) — anyone who can reach this port is an admin.",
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
const getUser = authenticator
  ? (request: Request) => authenticator.getUser(request)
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
const authRoutes = {
  "/login": { GET: authenticator?.login ?? goHome },
  "/oauth/callback": { GET: authenticator?.callback ?? goHome },
  "/logout": {
    POST: authenticator?.logout ?? (() => new Response(null, { status: 204 })),
  },
  "/hcb/connect": {
    GET: hcbConnector?.connect ?? (demoAutopay ? demoConnect : goHome),
  },
  "/hcb/callback": { GET: hcbConnector?.callback ?? goHome },
};

const server = Bun.serve({
  port: PORT,
  // Bun closes a connection after 10s of silence by default; cold Airtable/HCB loads can exceed that.
  idleTimeout: 120,
  // Host defaults to loopback; set DASH_HOST=0.0.0.0 only behind auth (e.g. in a container).
  hostname: process.env.DASH_HOST ?? "127.0.0.1",
  routes: {
    ...createApiRoutes(store, getUser, autopay),
    ...authRoutes,
    "/*": index,
  },
  development: process.env.NODE_ENV !== "production",
});

console.log(`[dashboard] http://${server.hostname}:${server.port}`);
