/**
 * Member auto-pay: a member signs in to HCB themselves, picks one of their HCB orgs, and each
 * month we transfer their seat price from that org to the HQ clearinghouse using *their* login.
 * The transfer memo carries the PAY- code, so the normal payment detection marks them paid.
 *
 * Failure policy: a declined or errored pull is retried after AUTOPAY_RETRY_GAP_MS; the third
 * failed pull in a month alerts the admin and deactivates the person. At most one *successful*
 * pull is ever made per person per month, so a slow payment detector can't cause a double charge.
 */
import type {
  AutopayAttemptRow,
  AutopayConfigInput,
  AutopayService,
  AutopayStatus,
  HcbOrgOption,
} from "../dashboard/types";
import {
  AUTOPAY_MAX_FAILURES,
  AUTOPAY_RETRY_GAP_MS,
  DRY_RUN,
  HQ_ORG_SLUG,
  SKIP_SLACK,
  TEST_EMAIL,
  TEST_MODE,
} from "./config";
import { isInsufficientFunds, reportShortfall } from "./shortfall";
import {
  HcbReconnectError,
  MemberHcbClient,
  isFailedTransferStatus,
  type CreatedTransfer,
} from "./autopayHcb";
import {
  AutopayStore,
  airtableTables,
  FAILURE_OUTCOMES,
  SecretBox,
  type AutopayAccount,
  type AutopayAttempt,
} from "./autopayStore";
import {
  buildAuthorizeUrl,
  exchangeAuthCode,
  getHcbClient,
} from "./hcbCreds";
import { resolveHcbRedirectUri } from "./hcbRedirect";

const RECENT_ATTEMPTS_SHOWN = 6;

/** Where HCB sends the member back after they approve access. */
export const HCB_DASH_REDIRECT_URI = resolveHcbRedirectUri();

/** Everything the engine needs from the outside world; tests swap these for fakes. */
export interface AutopayDeps {
  store: AutopayStore;
  hcb: Pick<MemberHcbClient, "createTransfer" | "getTransferStatus">;
  getTarget(
    userId: string,
    dryRun: boolean,
  ): Promise<{
    email: string;
    slackId?: string;
    deactivated: boolean;
    month: string;
    paid: boolean;
    amountCents: number;
    paymentCode?: string;
  }>;
  deactivate(userId: string, reason: string, dryRun: boolean): Promise<void>;
  dmUser(slackId: string | undefined, text: string): Promise<void>;
  /** Called when the member's org can't afford the transfer. Must not throw. */
  reportShortfall(shortfall: {
    userId: string;
    email: string;
    detail: string;
  }): Promise<void>;
  now(): Date;
}

function failuresOf(attempts: AutopayAttempt[]): AutopayAttempt[] {
  return attempts.filter((attempt) =>
    FAILURE_OUTCOMES.includes(attempt.outcome),
  );
}

function describeFailures(attempts: AutopayAttempt[]): string {
  return failuresOf(attempts)
    .map(
      (attempt, index) =>
        `${index + 1}. ${attempt.at} — ${attempt.detail ?? attempt.outcome}`,
    )
    .join("\n");
}

/** The memo/name HCB shows for the transfer; the PAY- code is what payment detection matches on. */
export function buildTransferName(month: string, paymentCode: string): string {
  return `Claude ${month} PAY-${paymentCode}`;
}

/** Deactivates after the last allowed failure. Safe to call again if a previous try threw part-way. */
async function escalateThirdFailure(
  deps: AutopayDeps,
  userId: string,
  attempts: AutopayAttempt[],
  dryRun: boolean,
): Promise<void> {
  const reason = `Failed pulls:\n${describeFailures(attempts)}`;
  await deps.deactivate(userId, reason, dryRun);
}

/**
 * Reacts to a failed pull that has *already been recorded*: tells the person, and on the last
 * allowed strike alerts the admin and deactivates them.
 */
async function handleFailure(
  deps: AutopayDeps,
  userId: string,
  target: Awaited<ReturnType<AutopayDeps["getTarget"]>>,
  detail: string,
  dryRun: boolean,
): Promise<void> {
  const attempts = await deps.store.listAttempts(userId, target.month);
  const failureCount = failuresOf(attempts).length;
  if (isInsufficientFunds(detail))
    await deps.reportShortfall({ userId, email: target.email, detail });

  if (failureCount >= AUTOPAY_MAX_FAILURES) {
    // The deactivation itself DMs the person, so no separate message here.
    await escalateThirdFailure(deps, userId, attempts, dryRun);
    return;
  }
  const remaining = AUTOPAY_MAX_FAILURES - failureCount;
  await deps.dmUser(
    target.slackId,
    `⚠️ Your Claude auto-pay from HCB failed for *${target.month}*: ${detail}\nI'll retry in about a day (${remaining} attempt${remaining === 1 ? "" : "s"} left, then your access is deactivated). You can fix it, or pay by hand, on the dashboard.`,
  );
}

/**
 * Checks on a transfer we submitted earlier. Returns "failed" (already logged as a failure),
 * "settled" (money moved, stop pulling) or "pending" (still being reviewed by HCB).
 */
async function resolveSubmittedAttempt(
  deps: AutopayDeps,
  account: AutopayAccount,
  attempt: AutopayAttempt,
): Promise<"failed" | "settled" | "pending"> {
  if (!attempt.outgoingTxId) return "pending";
  const status = await deps.hcb.getTransferStatus(
    account.userId,
    attempt.outgoingTxId,
  );
  if (isFailedTransferStatus(status)) {
    await deps.store.updateAttempt(
      attempt.id,
      "declined",
      { detail: `HCB ${status} the transfer` },
    );
    return "failed";
  }
  if (status === "completed") {
    await deps.store.updateAttempt(attempt.id, "settled");
    return "settled";
  }
  return "pending";
}

async function processAccount(
  deps: AutopayDeps,
  account: AutopayAccount,
  dryRun: boolean,
): Promise<void> {
  const target = await deps.getTarget(account.userId, dryRun);
  if (target.deactivated || target.paid) return;
  if (TEST_MODE && target.email !== TEST_EMAIL) return;

  const attempts = await deps.store.listAttempts(account.userId, target.month);

  const submitted = attempts.find((attempt) => attempt.outcome === "submitted");
  if (submitted) {
    let outcome: Awaited<ReturnType<typeof resolveSubmittedAttempt>>;
    try {
      outcome = await resolveSubmittedAttempt(deps, account, submitted);
    } catch (error) {
      console.error(
        `[autopay] couldn't check transfer ${submitted.transferId} for ${target.email}:`,
        error,
      );
      return; // can't tell yet; never fire a second transfer while the first is unresolved
    }
    if (outcome !== "failed") return;
    await handleFailure(
      deps,
      account.userId,
      target,
      "HCB declined the transfer",
      dryRun,
    );
    return;
  }

  if (attempts.some((attempt) => attempt.outcome === "settled")) return; // paid; waiting for payment detection

  const failures = failuresOf(attempts);
  if (failures.length >= AUTOPAY_MAX_FAILURES) {
    // A previous deactivation threw part-way through; finish it.
    await escalateThirdFailure(deps, account.userId, attempts, dryRun);
    return;
  }
  const last = attempts[attempts.length - 1];
  if (
    last &&
    deps.now().getTime() - new Date(last.at).getTime() < AUTOPAY_RETRY_GAP_MS
  )
    return;

  if (!target.paymentCode) {
    console.log(
      `[autopay] DRY RUN — ${target.email} has no ${target.month} PAY- code yet`,
    );
    return;
  }
  const name = buildTransferName(target.month, target.paymentCode);
  if (dryRun) {
    console.log(
      `[autopay] DRY RUN — would move $${(target.amountCents / 100).toFixed(2)} from "${account.sourceOrgName}" to ${HQ_ORG_SLUG} as "${name}" for ${target.email}`,
    );
    return;
  }

  // Logged before the money moves: if saving the result fails, this "submitted" row blocks
  // any further pull, so a storage outage can never cause a second charge.
  const attemptId = await deps.store.recordAttempt({
    userId: account.userId,
    month: target.month,
    at: deps.now().toISOString(),
    outcome: "submitted",
  });

  let transfer: CreatedTransfer;
  try {
    transfer = await deps.hcb.createTransfer(account.userId, {
      fromOrgId: account.sourceOrgId!,
      toOrgSlug: HQ_ORG_SLUG,
      name,
      amountCents: target.amountCents,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const outcome = error instanceof HcbReconnectError ? "error" : "declined";
    await deps.store.updateAttempt(attemptId, outcome, { detail });
    console.error(`[autopay] pull failed for ${target.email}: ${detail}`);
    await handleFailure(deps, account.userId, target, detail, dryRun);
    return;
  }

  const ids = {
    transferId: transfer.id,
    outgoingTxId: transfer.outgoingTransactionId,
  };
  if (isFailedTransferStatus(transfer.status)) {
    const detail = `HCB ${transfer.status} the transfer`;
    await deps.store.updateAttempt(attemptId, "declined", { ...ids, detail });
    await handleFailure(deps, account.userId, target, detail, dryRun);
    return;
  }
  await deps.store.updateAttempt(
    attemptId,
    transfer.status === "completed" ? "settled" : "submitted",
    ids,
  );
  console.log(
    `[autopay] pulled $${(target.amountCents / 100).toFixed(2)} for ${target.email} (transfer ${transfer.id}, ${transfer.status})`,
  );
}

let cycleRunning = false;

/**
 * One pass over every enabled auto-pay account. Errors are contained per account, and overlapping
 * passes are skipped, so a slow HCB call can't make two passes race into a double transfer.
 * @returns how many accounts were examined.
 */
export async function runAutopayCycle(
  deps: AutopayDeps,
  dryRun = DRY_RUN,
): Promise<number> {
  if (cycleRunning) return 0;
  cycleRunning = true;
  try {
    const accounts = await deps.store.listEnabledAccounts();
    for (const account of accounts) {
      try {
        await processAccount(deps, account, dryRun);
      } catch (error) {
        console.error(
          `[autopay] unexpected failure for ${account.userId}:`,
          error,
        );
      }
    }
    return accounts.length;
  } finally {
    cycleRunning = false;
  }
}

/** Wires the engine to the real billing module and Slack. Imported lazily so tests and the dashboard stay light. */
export async function createDefaultDeps(
  store: AutopayStore,
): Promise<AutopayDeps> {
  const [billing, slack, config] = await Promise.all([
    import("./billing"),
    import("./slack"),
    import("./config"),
  ]);
  return {
    store,
    hcb: new MemberHcbClient(store),
    getTarget: billing.getAutopayTarget,
    deactivate: (userId, reason, dryRun) =>
      billing.deactivateForFailedAutopay(
        userId,
        reason,
        dryRun,
        dryRun || config.SKIP_SLACK,
      ),
    dmUser: async (slackId, text) => {
      if (slackId) await slack.sendSlackDm(slackId, text);
    },
    reportShortfall,
    now: () => new Date(),
  };
}

/** Builds the store from the environment, or undefined when auto-pay isn't set up (no key or HCB client). */
export function createAutopayStoreFromEnv(): AutopayStore | undefined {
  const passphrase = process.env.AUTOPAY_ENCRYPTION_KEY;
  if (!passphrase || !getHcbClient()) return undefined;
  return new AutopayStore(airtableTables, new SecretBox(passphrase));
}

/** The member-facing side: connecting an HCB login, picking the source org, reading status. */
export class AutopayManager implements AutopayService {
  private readonly hcb: MemberHcbClient;

  constructor(private readonly store: AutopayStore) {
    this.hcb = new MemberHcbClient(store);
  }

  /** URL that sends the member to HCB to approve access; `state` is checked on the way back. */
  buildConnectUrl(state: string): string {
    const client = getHcbClient();
    if (!client) throw new Error("HCB_CLIENT_ID is not configured.");
    return buildAuthorizeUrl(client.clientId, HCB_DASH_REDIRECT_URI, state);
  }

  /** Exchanges the authorization code for the member's own tokens and saves them (encrypted). */
  async completeConnect(userId: string, code: string): Promise<void> {
    const client = getHcbClient();
    if (!client) throw new Error("HCB_CLIENT_ID is not configured.");
    const { creds } = await exchangeAuthCode(
      code,
      client,
      HCB_DASH_REDIRECT_URI,
    );
    await this.store.saveLogin(userId, {
      accessToken: creds.accessToken,
      refreshToken: creds.refreshToken,
    });
    const hcbUserName = await this.hcb.getUserName(userId);
    if (hcbUserName)
      await this.store.saveLogin(userId, {
        accessToken: creds.accessToken,
        refreshToken: (await this.store.getAccount(userId))!.refreshToken,
        hcbUserName,
      });
  }

  async getStatus(userId: string): Promise<AutopayStatus> {
    const account = await this.store.getAccount(userId);
    const month = new Date().toLocaleString("en-US", {
      month: "long",
      year: "numeric",
    });
    const attempts: AutopayAttemptRow[] = (
      await this.store.listRecentAttempts(userId, RECENT_ATTEMPTS_SHOWN)
    ).map((attempt) => ({
        month: attempt.month,
        at: attempt.at,
        outcome: attempt.outcome,
        detail: attempt.detail,
      }));
    return {
      available: true,
      connected: Boolean(account),
      hcbUserName: account?.hcbUserName,
      sourceOrgId: account?.sourceOrgId,
      sourceOrgName: account?.sourceOrgName,
      enabled: Boolean(account?.enabled),
      needsReconnect: Boolean(account?.needsReconnect),
      failuresThisMonth: failuresOf(await this.store.listAttempts(userId, month))
        .length,
      maxFailures: AUTOPAY_MAX_FAILURES,
      attempts,
    };
  }

  async listOrgs(userId: string): Promise<HcbOrgOption[]> {
    const orgs = await this.hcb.listOrgs(userId);
    return orgs
      .filter((org) => org.slug !== HQ_ORG_SLUG)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Saves the chosen source org. The id must be an org the member manages, as HCB reports it. */
  async configure(
    userId: string,
    input: AutopayConfigInput,
  ): Promise<AutopayStatus> {
    const org = (await this.listOrgs(userId)).find(
      (candidate) => candidate.id === input.sourceOrgId,
    );
    if (!org) throw new Error("You need to be a manager of that HCB organization.");
    await this.store.setSource(userId, {
      orgId: org.id,
      orgName: org.name,
      // Always on once an org is chosen; disconnecting HCB is how to stop.
      enabled: true,
    });
    return this.getStatus(userId);
  }

  async disconnect(userId: string): Promise<void> {
    await this.store.deleteAccount(userId);
  }
}
