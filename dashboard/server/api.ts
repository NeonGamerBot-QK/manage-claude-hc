import type { DashboardStore, NewInviteInput, PaymentPatch, UserPatch } from "../types";
import type { SessionUser } from "./auth";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SLACK_ID_PATTERN = /^[UW][A-Z0-9]+$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const RECORD_ID_PATTERN = /^[A-Za-z0-9_-]{3,40}$/;

/** Thrown for bad client input; the router turns it into a 400 instead of a 500. */
export class ValidationError extends Error {}

function json(data: unknown, status = 200): Response {
    return Response.json(data, { status });
}

function requireRecordId(id: string | undefined): string {
    if (!id || !RECORD_ID_PATTERN.test(id)) throw new ValidationError("Invalid record id.");
    return id;
}

function optionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
    const value = body[key];
    if (value === undefined) return undefined;
    if (typeof value !== "boolean") throw new ValidationError(`"${key}" must be a boolean.`);
    return value;
}

function optionalString(body: Record<string, unknown>, key: string, pattern: RegExp, hint: string, allowEmpty = false): string | undefined {
    const value = body[key];
    if (value === undefined) return undefined;
    if (typeof value !== "string") throw new ValidationError(`"${key}" must be a string.`);
    const trimmed = value.trim();
    if (allowEmpty && trimmed === "") return "";
    if (!pattern.test(trimmed)) throw new ValidationError(`"${key}" ${hint}.`);
    return trimmed;
}

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
    const body = await request.json().catch(() => undefined);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ValidationError("Request body must be a JSON object.");
    return body as Record<string, unknown>;
}

/** Validates a user edit down to the three fields the dashboard is allowed to change. */
export function parseUserPatch(body: Record<string, unknown>): UserPatch {
    const patch: UserPatch = {
        premium: optionalBoolean(body, "premium"),
        deactivated: optionalBoolean(body, "deactivated"),
        slackId: optionalString(body, "slackId", SLACK_ID_PATTERN, "must look like a Slack ID (e.g. U01ABC2DEF3)", true),
    };
    if (Object.values(patch).every((value) => value === undefined)) throw new ValidationError("Nothing to update.");
    return patch;
}

/** Validates a payment edit (paid flag + date, txn id, late/demoted flags). */
export function parsePaymentPatch(body: Record<string, unknown>): PaymentPatch {
    const txnId = body["txnId"];
    if (txnId !== undefined && (typeof txnId !== "string" || txnId.length > 100)) throw new ValidationError('"txnId" must be a short string.');
    const patch: PaymentPatch = {
        paid: optionalBoolean(body, "paid"),
        paymentDate: optionalString(body, "paymentDate", DATE_PATTERN, "must be YYYY-MM-DD"),
        txnId: typeof txnId === "string" ? txnId.trim() : undefined,
        lateOne: optionalBoolean(body, "lateOne"),
        lateTwo: optionalBoolean(body, "lateTwo"),
        demoted: optionalBoolean(body, "demoted"),
    };
    if (Object.values(patch).every((value) => value === undefined)) throw new ValidationError("Nothing to update.");
    return patch;
}

const MAX_SLACK_QUERY_LENGTH = 100;

/** Trims and bounds a Slack search query. An empty query is fine and simply returns no matches. */
export function parseSlackQuery(raw: string | null): string {
    const query = (raw ?? "").trim();
    if (query.length > MAX_SLACK_QUERY_LENGTH) throw new ValidationError(`"q" must be at most ${MAX_SLACK_QUERY_LENGTH} characters.`);
    return query;
}

/** Validates the "Add Claude user" form. */
export function parseNewInvite(body: Record<string, unknown>): NewInviteInput {
    const email = optionalString(body, "email", EMAIL_PATTERN, "must be a valid email address");
    const orgId = optionalString(body, "orgId", RECORD_ID_PATTERN, "must be a paying org id");
    if (!email || !orgId) throw new ValidationError('"email" and "orgId" are required.');
    return { email, orgId, premium: optionalBoolean(body, "premium") ?? false };
}

/**
 * Cross-site request guard. There is no login, so without this any web page the admin visits
 * could fire writes at localhost. Browsers always send Origin on cross-origin writes.
 */
export function isSameOrigin(request: Request): boolean {
    const origin = request.headers.get("origin");
    if (!origin) return true; // curl / same-origin GET navigations
    try {
        return new URL(origin).host === new URL(request.url).host;
    } catch {
        return false;
    }
}

/**
 * Builds the `/api/*` route table, bound to one store. When `getUser` is given, every route
 * requires a signed-in user (401 otherwise); without it the API is open (auth disabled).
 */
export function createApiRoutes(store: DashboardStore, getUser?: (request: Request) => SessionUser | undefined) {
    /** Wraps a handler so thrown errors become JSON responses and cross-origin writes are refused. */
    const handle = (action: (request: Request & { params: Record<string, string> }) => Promise<unknown>, successStatus = 200) =>
        async (request: Request & { params: Record<string, string> }): Promise<Response> => {
            if (getUser && !getUser(request)) return json({ error: "Not signed in." }, 401);
            if (request.method !== "GET" && !isSameOrigin(request)) return json({ error: "Cross-origin request refused." }, 403);
            try {
                const result = await action(request);
                return result === undefined ? new Response(null, { status: 204 }) : json(result, successStatus);
            } catch (error) {
                if (error instanceof ValidationError) return json({ error: error.message }, 400);
                const message = error instanceof Error ? error.message : String(error);
                console.error(`[dashboard] ${request.method} ${new URL(request.url).pathname} failed:`, error);
                return json({ error: message }, 500);
            }
        };

    return {
        "/api/me": { GET: handle(async (request) => getUser?.(request) ?? { id: "local", name: "Local admin" }) },
        "/api/overview": { GET: handle(() => store.getOverview()) },
        "/api/status": { GET: handle(() => store.getStatus()) },
        "/api/orgs": { GET: handle(() => store.listOrgs()) },
        "/api/users": { GET: handle(() => store.listUsers()) },
        "/api/slack/users": { GET: handle(async (request) => store.searchSlackUsers(parseSlackQuery(new URL(request.url).searchParams.get("q")))) },
        "/api/preview/:id": { GET: handle(async (request) => store.getPersonView(requireRecordId(request.params.id))) },
        "/api/users/:id": {
            PATCH: handle(async (request) => store.updateUser(requireRecordId(request.params.id), parseUserPatch(await readJsonObject(request)))),
            DELETE: handle(async (request) => store.deleteUser(requireRecordId(request.params.id))),
        },
        "/api/payments": { GET: handle(() => store.listPayments()) },
        "/api/payments/:id": {
            PATCH: handle(async (request) => store.updatePayment(requireRecordId(request.params.id), parsePaymentPatch(await readJsonObject(request)))),
        },
        "/api/invites": {
            GET: handle(() => store.listInvites()),
            POST: handle(async (request) => store.createInvite(parseNewInvite(await readJsonObject(request))), 201),
        },
        "/api/invites/:id": {
            DELETE: handle(async (request) => store.cancelInvite(requireRecordId(request.params.id))),
        },
    };
}
