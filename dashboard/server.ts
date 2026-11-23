/**
 * Admin dashboard server. Run with `bun run dash` (hot reload). Sign-in is Hack Club Auth
 * (see server/auth.ts); the page shell is public but every /api route needs a session. Uses the real Airtable base when AIRTABLE_API_KEY + AIRTABLE_BASE are set (and
 * DASH_DEMO isn't), otherwise an in-memory demo dataset so the UI is explorable out of the box.
 */
import index from "./index.html";
import { createApiRoutes } from "./server/api";
import { Authenticator, loadAuthConfig } from "./server/auth";
import { DemoStore } from "./server/demoStore";
import type { DashboardStore } from "./types";

const PORT = Number(process.env.DASH_PORT ?? 3100);
const useDemoData = process.env.DASH_DEMO === "1" || !process.env.AIRTABLE_API_KEY || !process.env.AIRTABLE_BASE;

/** Loads the Airtable store lazily: importing it eagerly would build an Airtable client without credentials. */
async function createStore(): Promise<DashboardStore> {
    if (useDemoData) {
        console.log("[dashboard] No Airtable credentials (or DASH_DEMO=1) — serving in-memory demo data.");
        return new DemoStore();
    }
    const { AirtableStore } = await import("./server/airtableStore");
    console.log("[dashboard] Connected to the live Airtable base — edits are real.");
    return new AirtableStore();
}

const store = await createStore();

const authConfig = process.env.DASH_AUTH === "off" ? undefined : loadAuthConfig();
const authenticator = authConfig ? new Authenticator(authConfig) : undefined;
console.log(authenticator ? "[dashboard] Hack Club Auth login enabled." : "[dashboard] WARNING: auth is OFF (DASH_AUTH=off or no HCA_CLIENT_ID/HCA_CLIENT_SECRET) — anyone who can reach this port is an admin.");

// With auth off these routes still exist but just send you home, so links to /login never 404.
const goHome = () => new Response(null, { status: 302, headers: { Location: "/" } });
const authRoutes = {
    "/login": { GET: authenticator?.login ?? goHome },
    "/oauth/callback": { GET: authenticator?.callback ?? goHome },
    "/logout": { POST: authenticator?.logout ?? (() => new Response(null, { status: 204 })) },
};

const server = Bun.serve({
    port: PORT,
    // Bun closes a connection after 10s of silence by default; cold Airtable/HCB loads can exceed that.
    idleTimeout: 120,
    // Host defaults to loopback; set DASH_HOST=0.0.0.0 only behind auth (e.g. in a container).
    hostname: process.env.DASH_HOST ?? "127.0.0.1",
    routes: {
        ...createApiRoutes(store, authenticator && ((request) => authenticator.getUser(request))),
        ...authRoutes,
        "/*": index,
    },
    development: process.env.NODE_ENV !== "production",
});

console.log(`[dashboard] http://${server.hostname}:${server.port}`);
