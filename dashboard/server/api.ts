import { AUTOPAY_MAX_FAILURES } from "../../modules/config";
import type {
  AutopayConfigInput,
  AutopayService,
  AutopayStatus,
  CurrentUser,
  DashboardStore,
  NewInviteInput,
  PaymentPatch,
  SelfView,
  UserPatch,
} from "../types";
import type { SessionUser } from "./auth";

import { needsAutopaySetup } from "./autopayPrompt";
import type { LongTermService } from "./longTerm";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SLACK_ID_PATTERN = /^[UW][A-Z0-9]+$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const RECORD_ID_PATTERN = /^[A-Za-z0-9_-]{3,40}$/;
const HCB_ORG_ID_PATTERN = /^[A-Za-z0-9_-]{3,60}$/;

/** Shown when the server has no HCB client / encryption key, so the page can say so instead of erroring. */
const UNAVAILABLE_AUTOPAY: AutopayStatus = {
  available: false,
  connected: false,
  enabled: false,
  needsReconnect: false,
  failuresThisMonth: 0,
  maxFailures: AUTOPAY_MAX_FAILURES,
  attempts: [],
};

/** Thrown for bad client input; the router turns it into a 400 instead of a 500. */
export class ValidationError extends Error {}

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

function requireRecordId(id: string | undefined): string {
  if (!id || !RECORD_ID_PATTERN.test(id))
    throw new ValidationError("Invalid record id.");
  return id;
}

function optionalBoolean(
  body: Record<string, unknown>,
  key: string,
): boolean | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean")
    throw new ValidationError(`"${key}" must be a boolean.`);
  return value;
}

function optionalString(
  body: Record<string, unknown>,
  key: string,
  pattern: RegExp,
  hint: string,
  allowEmpty = false,
): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string")
    throw new ValidationError(`"${key}" must be a string.`);
  const trimmed = value.trim();
  if (allowEmpty && trimmed === "") return "";
  if (!pattern.test(trimmed)) throw new ValidationError(`"${key}" ${hint}.`);
  return trimmed;
}

async function readJsonObject(
  request: Request,
): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => undefined);
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new ValidationError("Request body must be a JSON object.");
  return body as Record<string, unknown>;
}

/** Validates a user edit down to the three fields the dashboard is allowed to change. */
export function parseUserPatch(body: Record<string, unknown>): UserPatch {
  const patch: UserPatch = {
    premium: optionalBoolean(body, "premium"),
    deactivated: optionalBoolean(body, "deactivated"),
    slackId: optionalString(
      body,
      "slackId",
      SLACK_ID_PATTERN,
      "must look like a Slack ID (e.g. U01ABC2DEF3)",
      true,
    ),
  };
  if (Object.values(patch).every((value) => value === undefined))
    throw new ValidationError("Nothing to update.");
  return patch;
}

/** Validates a payment edit (paid flag + date, txn id, late/demoted flags). */
export function parsePaymentPatch(body: Record<string, unknown>): PaymentPatch {
  const txnId = body["txnId"];
  if (txnId !== undefined && (typeof txnId !== "string" || txnId.length > 100))
    throw new ValidationError('"txnId" must be a short string.');
  const patch: PaymentPatch = {
    paid: optionalBoolean(body, "paid"),
    paymentDate: optionalString(
      body,
      "paymentDate",
      DATE_PATTERN,
      "must be YYYY-MM-DD",
    ),
    txnId: typeof txnId === "string" ? txnId.trim() : undefined,
    lateOne: optionalBoolean(body, "lateOne"),
    lateTwo: optionalBoolean(body, "lateTwo"),
    demoted: optionalBoolean(body, "demoted"),
  };
  if (Object.values(patch).every((value) => value === undefined))
    throw new ValidationError("Nothing to update.");
  return patch;
}

/** Validates the member's auto-pay choice: which HCB org to pull from, and whether it is switched on. */
export function parseAutopayConfig(
  body: Record<string, unknown>,
): AutopayConfigInput {
  const sourceOrgId = optionalString(
    body,
    "sourceOrgId",
    HCB_ORG_ID_PATTERN,
    "must be an HCB organization id",
  );
  const enabled = optionalBoolean(body, "enabled");
  if (!sourceOrgId || enabled === undefined)
    throw new ValidationError('"sourceOrgId" and "enabled" are required.');
  return { sourceOrgId, enabled };
}

const MAX_SLACK_QUERY_LENGTH = 100;

/** Trims and bounds a Slack search query. An empty query is fine and simply returns no matches. */
export function parseSlackQuery(raw: string | null): string {
  const query = (raw ?? "").trim();
  if (query.length > MAX_SLACK_QUERY_LENGTH)
    throw new ValidationError(
      `"q" must be at most ${MAX_SLACK_QUERY_LENGTH} characters.`,
    );
  return query;
}

/** Validates the "Add Claude user" form. */
export function parseNewInvite(body: Record<string, unknown>): NewInviteInput {
  const email = optionalString(
    body,
    "email",
    EMAIL_PATTERN,
    "must be a valid email address",
  );
  const orgId = optionalString(
    body,
    "orgId",
    RECORD_ID_PATTERN,
    "must be a paying org id",
  );
  if (!email || !orgId)
    throw new ValidationError('"email" and "orgId" are required.');
  const slackId = optionalString(
    body,
    "slackId",
    SLACK_ID_PATTERN,
    "must look like a Slack ID (e.g. U01ABC2DEF3)",
  );
  return {
    email,
    slackId,
    orgId,
    premium: optionalBoolean(body, "premium") ?? false,
  };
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

const LOCAL_ADMIN: SessionUser = {
  id: "local",
  name: "Local admin",
  role: "admin",
};

/**
 * Builds the `/api/*` route table, bound to one store. When `getUser` is given, every route
 * requires a signed-in user (401 otherwise); without it the API is open and everyone is the local
 * admin (auth disabled). Admin routes need `role: "admin"` (403 for members); the self-service
 * routes are open to any signed-in member and only ever touch that member's own records.
 * `autopay` is the member auto-pull service, or undefined when it isn't configured.
 */
export function createApiRoutes(
  store: DashboardStore,
  getUser?: (request: Request) => SessionUser | undefined,
  autopay?: AutopayService,
  longTerm?: LongTermService,
) {
  type ApiRequest = Request & { params: Record<string, string> };

  /**
   * Wraps a handler so thrown errors become JSON responses, cross-origin writes are refused and
   * the caller's role is checked. `access: "member"` lets any signed-in user through.
   */
  const handle =
    (
      action: (request: ApiRequest, user: SessionUser) => Promise<unknown>,
      options: { access?: "admin" | "member"; successStatus?: number } = {},
    ) =>
    async (request: ApiRequest): Promise<Response> => {
      const user = getUser ? getUser(request) : LOCAL_ADMIN;
      if (!user) return json({ error: "Not signed in." }, 401);
      if ((options.access ?? "admin") === "admin" && user.role !== "admin")
        return json({ error: "Admins only." }, 403);
      if (request.method !== "GET" && !isSameOrigin(request))
        return json({ error: "Cross-origin request refused." }, 403);
      try {
        const result = await action(request, user);
        return result === undefined
          ? new Response(null, { status: 204 })
          : json(result, options.successStatus ?? 200);
      } catch (error) {
        if (error instanceof ValidationError)
          return json({ error: error.message }, 400);
        const message = error instanceof Error ? error.message : String(error);
        console.error(
          `[dashboard] ${request.method} ${new URL(request.url).pathname} failed:`,
          error,
        );
        return json({ error: message }, 500);
      }
    };
  const member = { access: "member" } as const;

  /** The signed-in member's own Claude user id, or a readable error if no record matches their login. */
  const requireOwnUserId = async (user: SessionUser): Promise<string> => {
    const userId = await store.findUserId({
      email: user.email,
      slackId: user.slackId,
    });
    if (!userId)
      throw new ValidationError(
        "No Claude account is linked to your login. Ask neon to add you, or to set your Slack ID.",
      );
    return userId;
  };
  const requireAutopay = (): AutopayService => {
    if (!autopay)
      throw new ValidationError("Auto-pay isn't set up on this server.");
    return autopay;
  };

  return {
    "/api/me": {
      GET: handle(
        async (_request, user): Promise<CurrentUser> => ({
          id: user.id,
          name: user.name,
          email: user.email,
          slackId: user.slackId,
          role: user.role,
        }),
        member,
      ),
    },
    // Member (self-service) routes: the same things the Slack Home tab offers, plus auto-pay.
    "/api/self": {
      GET: handle(async (_request, user): Promise<SelfView> => {
        const userId = await store.findUserId({
          email: user.email,
          slackId: user.slackId,
        });
        if (!userId) return { linked: false };
        const [person, payInstructions, askForAutopay] = await Promise.all([
          store.getPersonView(userId),
          store.getPaymentInstructions(userId).catch(() => undefined),
          // A failed lookup only means no popup; the page itself still loads.
          (async () =>
            autopay
              ? needsAutopaySetup(
                  await store.hasPaymentFlag(userId),
                  await autopay.getStatus(userId),
                )
              : false)().catch(() => false),
        ]);
        return {
          linked: true,
          person,
          payInstructions,
          needsAutopaySetup: askForAutopay,
        };
      }, member),
    },
    "/api/stats": { GET: handle(() => store.getPublicStats(), member) },
    "/api/long-term": {
      GET: handle(
        async (_request, user) =>
          longTerm
            ? longTerm.getStatus(await requireOwnUserId(user))
            : { available: false, premium: false, options: [] },
        member,
      ),
      POST: handle(async (request, user) => {
        if (!longTerm)
          throw new ValidationError("Long term payment isn't available.");
        const body = await readJsonObject(request);
        return longTerm
          .start(
            await requireOwnUserId(user),
            Number(body["months"]),
            String(body["confirmation"] ?? ""),
          )
          .catch((error: Error) => {
            throw new ValidationError(error.message);
          });
      }, member),
      DELETE: handle(async (_request, user) => {
        await longTerm?.cancel(await requireOwnUserId(user));
        return { ok: true };
      }, member),
    },
    "/api/autopay": {
      GET: handle(
        async (_request, user) =>
          autopay
            ? autopay.getStatus(await requireOwnUserId(user))
            : UNAVAILABLE_AUTOPAY,
        member,
      ),
      PUT: handle(
        async (request, user) =>
          requireAutopay().configure(
            await requireOwnUserId(user),
            parseAutopayConfig(await readJsonObject(request)),
          ),
        member,
      ),
      DELETE: handle(
        async (_request, user) =>
          requireAutopay().disconnect(await requireOwnUserId(user)),
        member,
      ),
    },
    "/api/autopay/orgs": {
      GET: handle(
        async (_request, user) =>
          requireAutopay().listOrgs(await requireOwnUserId(user)),
        member,
      ),
    },
    // Admin routes.
    "/api/overview": { GET: handle(() => store.getOverview()) },
    "/api/status": { GET: handle(() => store.getStatus()) },
    "/api/orgs": { GET: handle(() => store.listOrgs()) },
    "/api/users": { GET: handle(() => store.listUsers()) },
    "/api/slack/users": {
      GET: handle(async (request) =>
        store.searchSlackUsers(
          parseSlackQuery(new URL(request.url).searchParams.get("q")),
        ),
      ),
    },
    "/api/preview/:id": {
      GET: handle(async (request) =>
        store.getPersonView(requireRecordId(request.params.id)),
      ),
    },
    "/api/users/:id": {
      PATCH: handle(async (request) => {
        const id = requireRecordId(request.params.id);
        const patch = parseUserPatch(await readJsonObject(request));
        // A running long-term plan locks the plan type.
        if (patch.premium !== undefined && (await longTerm?.isLocked(id)))
          throw new ValidationError(
            "They have a long-term plan, so their plan type is locked.",
          );
        return store.updateUser(id, patch);
      }),
      DELETE: handle(async (request) =>
        store.deleteUser(requireRecordId(request.params.id)),
      ),
    },
    "/api/payments": { GET: handle(() => store.listPayments()) },
    "/api/payments/:id": {
      PATCH: handle(async (request) =>
        store.updatePayment(
          requireRecordId(request.params.id),
          parsePaymentPatch(await readJsonObject(request)),
        ),
      ),
    },
    "/api/invites": {
      GET: handle(() => store.listInvites()),
      POST: handle(
        async (request) =>
          store.createInvite(parseNewInvite(await readJsonObject(request))),
        { successStatus: 201 },
      ),
    },
    "/api/invites/:id": {
      DELETE: handle(async (request) =>
        store.cancelInvite(requireRecordId(request.params.id)),
      ),
    },
  };
}
