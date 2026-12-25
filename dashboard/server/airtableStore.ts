import type Airtable from "airtable";
import {
  createRecords,
  deleteRecords,
  getRecords,
  updateRecords,
} from "../../modules/airtable";
import {
  BILLING_INTERVAL_MS,
  DRY_RUN,
  LATE_ONE_AFTER_DAYS,
  PREMIUM_SEAT_PRICE_USD,
  SEAT_PRICE_USD,
  SKIP_SLACK,
  TEST_MODE,
} from "../../modules/config";
import type {
  BotStatus,
  DashboardStore,
  Identity,
  InviteRow,
  NewInviteInput,
  OrgRow,
  Overview,
  OverviewStats,
  PaymentInstructions,
  PaymentPatch,
  PaymentRow,
  PersonView,
  SlackUserMatch,
  UserPatch,
  UserRow,
} from "../types";
import {
  buildOverview,
  buildPersonView,
  currentMonthLabel,
  deriveBillingState,
  matchIdentity,
  monthSortKey,
} from "./derive";

type AirtableRecord = Airtable.Record<Airtable.FieldSet>;

const CLAUDE_USERS_TABLE =
  process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
const ORGS_TABLE = process.env.AIRTABLE_ORGS_TABLE ?? "Claude Paying Orgs";
const PAYMENTS_TABLE = process.env.AIRTABLE_PAYMENTS_TABLE ?? "Payments";
const PAYMENT_CODE_FIELD = "payment-id-confirmation";
const INVITE_CODE_PREFIX = "INV";
// Paying orgs billing ignores entirely (mirrors SKIPPED_PAYEE_IDS in modules/billing.ts).
const SKIPPED_ORG_IDS = new Set(["reckH1GVrF8KIVLAR"]);
const HCB_CACHE_MS = 60 * 1000;

const startedAt = new Date();

function linkedIds(record: AirtableRecord, field: string): string[] {
  return (record.fields[field] as string[] | undefined) ?? [];
}

function createdTimeOf(record: AirtableRecord): string {
  return (record as unknown as { _rawJson: { createdTime: string } })._rawJson
    .createdTime;
}

function seatPrice(premium: boolean): number {
  return premium ? PREMIUM_SEAT_PRICE_USD : SEAT_PRICE_USD;
}

function isInviteCode(code: unknown): boolean {
  return typeof code === "string" && code.startsWith(INVITE_CODE_PREFIX);
}

/** Everything one dashboard request needs, fetched in parallel from the three tables. */
async function loadTables() {
  const [users, orgs, payments] = await Promise.all([
    getRecords(CLAUDE_USERS_TABLE),
    getRecords(ORGS_TABLE),
    getRecords(PAYMENTS_TABLE),
  ]);
  return { users, orgs, payments };
}

function buildOrgNames(orgs: AirtableRecord[]): Map<string, string> {
  return new Map(
    orgs.map((org) => [
      org.id,
      (org.fields["Paid From"] as string | undefined) ?? org.id,
    ]),
  );
}

function toPaymentRow(
  record: AirtableRecord,
  users: Map<string, AirtableRecord>,
): PaymentRow {
  const personIds = linkedIds(record, "person");
  const people = personIds
    .map((id) => users.get(id))
    .filter((person): person is AirtableRecord => Boolean(person));
  const premium = Boolean(people[0]?.fields["premium"]);
  return {
    id: record.id,
    month: (record.fields["Month"] as string | undefined) ?? "—",
    personId: personIds[0],
    personEmail:
      people.map((person) => person.fields["Email"] as string).join(", ") ||
      "—",
    amountUsd: seatPrice(premium),
    paid: Boolean(record.fields["date of payment"]),
    paymentDate: record.fields["date of payment"] as string | undefined,
    txnId: record.fields["txn"] as string | undefined,
    lateOne: Boolean(record.fields["Late One "]),
    lateTwo: Boolean(record.fields["Late two"]),
    demoted: Boolean(record.fields["Demoted"]),
    code: record.fields[PAYMENT_CODE_FIELD] as string | undefined,
    createdAt: createdTimeOf(record),
  };
}

/**
 * Picks each person's current-month bill. A person's own record wins; a record shared by a
 * group (from before billing went per-person) only counts once it is paid. Invite rows aren't bills.
 */
function indexCurrentMonthPayments(
  payments: PaymentRow[],
  month: string,
): Map<string, PaymentRow> {
  const byPerson = new Map<string, PaymentRow>();
  for (const payment of payments) {
    if (
      payment.month !== month ||
      isInviteCode(payment.code) ||
      !payment.personId
    )
      continue;
    byPerson.set(payment.personId, payment);
  }
  return byPerson;
}

function toUserRow(
  record: AirtableRecord,
  orgNames: Map<string, string>,
  currentPayments: Map<string, PaymentRow>,
): UserRow {
  const premium = Boolean(record.fields["premium"]);
  const deactivated = Boolean(record.fields["account deactivated"]);
  const orgIds = linkedIds(record, "Claude Paying Orgs");
  const payment = currentPayments.get(record.id);
  return {
    id: record.id,
    email: (record.fields["Email"] as string | undefined) ?? record.id,
    slackId: record.fields["Slack ID"] as string | undefined,
    premium,
    deactivated,
    hasClaudeUuid: Boolean(record.fields["Claude UUID"]),
    orgIds,
    orgNames: orgIds.map((id) => orgNames.get(id) ?? id),
    monthlyUsd: seatPrice(premium),
    billingState: deriveBillingState(payment, deactivated),
    paymentCode: payment?.code,
  };
}

/** Billed users: at least one paying org that billing doesn't skip (pending invites have none). */
function isBillable(record: AirtableRecord): boolean {
  return linkedIds(record, "Claude Paying Orgs").some(
    (orgId) => !SKIPPED_ORG_IDS.has(orgId),
  );
}

let cachedHcb:
  | {
      value: { balanceUsd?: number; anthropicChargedUsd?: number };
      expiresAt: number;
    }
  | undefined;
let hcbInFlight:
  | Promise<{ balanceUsd?: number; anthropicChargedUsd?: number }>
  | undefined;
// A cold HCB fetch (token refresh + paginated transactions) can take 10s+; the page shouldn't wait that long.
const HCB_WAIT_MS = 4000;

/** HCB figures are best-effort: missing creds or an outage just blanks those two cards. */
async function loadHcbFigures(): Promise<{
  balanceUsd?: number;
  anthropicChargedUsd?: number;
}> {
  if (cachedHcb && cachedHcb.expiresAt > Date.now()) return cachedHcb.value;

  // Keep fetching in the background after we stop waiting, so the next load has the numbers.
  hcbInFlight ??= fetchHcbFigures().finally(() => {
    hcbInFlight = undefined;
  });
  const timeout = new Promise<{
    balanceUsd?: number;
    anthropicChargedUsd?: number;
  }>((resolve) =>
    setTimeout(() => resolve(cachedHcb?.value ?? {}), HCB_WAIT_MS),
  );
  return Promise.race([hcbInFlight, timeout]);
}

async function fetchHcbFigures(): Promise<{
  balanceUsd?: number;
  anthropicChargedUsd?: number;
}> {
  const value: { balanceUsd?: number; anthropicChargedUsd?: number } = {};
  try {
    const hcb = await import("../../modules/hcb");
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const [balanceCents, transactions] = await Promise.all([
      hcb.getHqBalanceCents().catch(() => undefined),
      hcb.getHqTransactions(monthStart).catch(() => undefined),
    ]);
    if (balanceCents !== undefined) value.balanceUsd = balanceCents / 100;
    if (transactions)
      value.anthropicChargedUsd =
        transactions
          .filter(hcb.isAnthropicCharge)
          .reduce((total, tx) => total - tx.amount_cents, 0) / 100;
  } catch (error) {
    console.warn(
      "[dashboard] HCB figures unavailable:",
      error instanceof Error ? error.message : error,
    );
  }
  cachedHcb = { value, expiresAt: Date.now() + HCB_CACHE_MS };
  return value;
}

async function readLastBillingRun(): Promise<Date | undefined> {
  try {
    const file = Bun.file(
      new URL("../../billing-state.json", import.meta.url).pathname,
    );
    if (!(await file.exists())) return undefined;
    const { lastBillingRunAt } = (await file.json()) as {
      lastBillingRunAt?: string;
    };
    const parsed = lastBillingRunAt ? new Date(lastBillingRunAt) : undefined;
    return parsed && !Number.isNaN(parsed.getTime()) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function describeMode(): BotStatus["mode"] {
  if (DRY_RUN) return "dry-run";
  if (SKIP_SLACK) return "dry-run-2";
  if (TEST_MODE) return "test";
  return "live";
}

/** The real thing: reads and writes the same Airtable base the Slack bot bills from. */
export class AirtableStore implements DashboardStore {
  private async loadRows() {
    const { users, orgs, payments } = await loadTables();
    const orgNames = buildOrgNames(orgs);
    const userById = new Map(users.map((user) => [user.id, user]));
    const paymentRows = payments.map((payment) =>
      toPaymentRow(payment, userById),
    );
    const currentPayments = indexCurrentMonthPayments(
      paymentRows,
      currentMonthLabel(),
    );
    return {
      users,
      orgs,
      payments,
      orgNames,
      userById,
      paymentRows,
      currentPayments,
    };
  }

  async getOverview(): Promise<Overview> {
    const rows = await this.loadRows();
    const { users, orgNames, paymentRows, currentPayments } = rows;
    const billableUsers = users
      .filter(isBillable)
      .map((user) => toUserRow(user, orgNames, currentPayments));
    const pendingInvites = this.buildInvites(rows).length;
    const monthlyPayments = paymentRows.filter(
      (payment) => !isInviteCode(payment.code),
    );
    return buildOverview(
      billableUsers,
      monthlyPayments,
      pendingInvites,
      await loadHcbFigures(),
    );
  }

  async listUsers(): Promise<UserRow[]> {
    const { users, orgNames, currentPayments } = await this.loadRows();
    return users
      .map((user) => toUserRow(user, orgNames, currentPayments))
      .sort((a, b) => a.email.localeCompare(b.email));
  }

  async hasPaymentFlag(userId: string): Promise<boolean> {
    const { users } = await this.loadRows();
    const record = users.find((candidate) => candidate.id === userId);
    return Boolean(record?.fields["No Payment history"]);
  }

  async getPersonView(userId: string): Promise<PersonView> {
    const { users, orgNames, paymentRows, currentPayments } =
      await this.loadRows();
    const record = users.find((candidate) => candidate.id === userId);
    if (!record) throw new Error(`No Claude user with id ${userId}.`);
    // Invite-seat payments aren't monthly bills, so a person never sees them in their history.
    const monthly = paymentRows.filter(
      (payment) => !isInviteCode(payment.code),
    );
    return buildPersonView(
      toUserRow(record, orgNames, currentPayments),
      monthly,
    );
  }

  async findUserId(identity: Identity): Promise<string | undefined> {
    const { users } = await this.loadRows();
    return matchIdentity(
      users.map((user) => ({
        id: user.id,
        slackId: user.fields["Slack ID"] as string | undefined,
        email: user.fields["Email"] as string | undefined,
      })),
      identity,
    );
  }

  async getPublicStats(): Promise<OverviewStats> {
    return (await this.getOverview()).stats;
  }

  async getPaymentInstructions(
    userId: string,
  ): Promise<PaymentInstructions | undefined> {
    const { currentPayments } = await this.loadRows();
    const payment = currentPayments.get(userId);
    if (!payment || payment.paid || !payment.code) return undefined;
    // Same code and links the bot's own payment DMs use, so a payment made through them is detected automatically.
    const { getUserPaymentInfo } = await import("../../modules/billing");
    const info = await getUserPaymentInfo(userId);
    return {
      amountUsd: info.amountDueMonthly,
      code: info.displayCode,
      donationUrl: info.donationUrl,
      monthlyDonationUrl: info.monthlyDonationUrl,
      transferUrl: info.transferUrl,
    };
  }

  async updateUser(id: string, patch: UserPatch): Promise<UserRow> {
    const fields: Airtable.FieldSet = {};
    if (patch.premium !== undefined) fields["premium"] = patch.premium;
    if (patch.deactivated !== undefined)
      fields["account deactivated"] = patch.deactivated;
    if (patch.slackId !== undefined) fields["Slack ID"] = patch.slackId;
    await updateRecords(CLAUDE_USERS_TABLE, [{ id, fields }]);
    const user = (await this.listUsers()).find(
      (candidate) => candidate.id === id,
    );
    if (!user) throw new Error(`Claude user ${id} disappeared after update.`);
    return user;
  }

  async deleteUser(id: string): Promise<void> {
    await deleteRecords(CLAUDE_USERS_TABLE, [id]);
  }

  async listPayments(): Promise<PaymentRow[]> {
    const { paymentRows } = await this.loadRows();
    return paymentRows
      .filter((payment) => !isInviteCode(payment.code))
      .sort(
        (a, b) =>
          monthSortKey(b.month) - monthSortKey(a.month) ||
          a.personEmail.localeCompare(b.personEmail),
      );
  }

  async updatePayment(id: string, patch: PaymentPatch): Promise<PaymentRow> {
    const fields: Airtable.FieldSet = {};
    if (patch.paid === true)
      fields["date of payment"] =
        patch.paymentDate ?? new Date().toISOString().slice(0, 10);
    // Airtable clears a date field when it is set to null.
    if (patch.paid === false) {
      fields["date of payment"] = null as unknown as string;
      fields["txn"] = null as unknown as string;
    }
    if (patch.txnId !== undefined) fields["txn"] = patch.txnId;
    if (patch.lateOne !== undefined) fields["Late One "] = patch.lateOne;
    if (patch.lateTwo !== undefined) fields["Late two"] = patch.lateTwo;
    if (patch.demoted !== undefined) fields["Demoted"] = patch.demoted;
    await updateRecords(PAYMENTS_TABLE, [{ id, fields }]);

    const payment = (await this.listPayments()).find(
      (candidate) => candidate.id === id,
    );
    if (!payment) throw new Error(`Payment ${id} disappeared after update.`);
    return payment;
  }

  async listInvites(): Promise<InviteRow[]> {
    return this.buildInvites(await this.loadRows());
  }

  /** Pending invites from rows that are already loaded: unpaid INV rows whose person has no paying org yet. */
  private buildInvites({
    payments,
    paymentRows,
    orgNames,
    userById,
  }: Awaited<ReturnType<AirtableStore["loadRows"]>>): InviteRow[] {
    const rawPaymentById = new Map(
      payments.map((record) => [record.id, record]),
    );
    const invites: InviteRow[] = [];
    for (const payment of paymentRows) {
      if (payment.paid || !isInviteCode(payment.code) || !payment.personId)
        continue;
      const user = userById.get(payment.personId);
      if (!user || linkedIds(user, "Claude Paying Orgs").length > 0) continue;
      const orgId = linkedIds(rawPaymentById.get(payment.id)!, "payee")[0];
      const premium = Boolean(user.fields["premium"]);
      invites.push({
        paymentRecordId: payment.id,
        userId: payment.personId,
        code: payment.code!,
        email: (user.fields["Email"] as string | undefined) ?? payment.personId,
        slackId: user.fields["Slack ID"] as string | undefined,
        premium,
        orgName: orgId ? (orgNames.get(orgId) ?? orgId) : "—",
        amountUsd: seatPrice(premium),
        createdAt: payment.createdAt,
      });
    }
    return invites;
  }

  async createInvite(
    input: NewInviteInput,
  ): Promise<{ paymentCode: string; amountUsd: number }> {
    // Reuse the bot's own flow so the invitee gets the exact same payment DM and PAY- code.
    const [{ createPendingInvite }, { lookupSlackIdByEmail }] =
      await Promise.all([
        import("../../modules/invites"),
        import("../../modules/slack"),
      ]);
    const orgs = await getRecords(ORGS_TABLE);
    const org = orgs.find((candidate) => candidate.id === input.orgId);
    if (!org) throw new Error(`No paying org with id ${input.orgId}.`);

    // Prefer the Slack ID the admin picked; only guess from the email when none was given.
    const slackId =
      input.slackId ??
      (await lookupSlackIdByEmail(input.email).catch(() => undefined));
    const created = await createPendingInvite({
      email: input.email,
      slackId,
      orgId: input.orgId,
      orgLabel: (org.fields["Paid From"] as string | undefined) ?? org.id,
      premium: input.premium,
    });
    return { paymentCode: created.paymentCode, amountUsd: created.amountUsd };
  }

  async searchSlackUsers(query: string): Promise<SlackUserMatch[]> {
    // Imported lazily so the Slack client is only loaded when someone actually searches.
    const { searchSlackUsers } = await import("../../modules/slackDirectory");
    return searchSlackUsers(query);
  }

  async cancelInvite(paymentRecordId: string): Promise<void> {
    const invite = (await this.listInvites()).find(
      (candidate) => candidate.paymentRecordId === paymentRecordId,
    );
    if (!invite)
      throw new Error(
        "No such pending invite (it may have been paid already).",
      );
    // Remove the payment row first: without it the user row is just an unbilled orphan.
    await deleteRecords(PAYMENTS_TABLE, [paymentRecordId]);
    await deleteRecords(CLAUDE_USERS_TABLE, [invite.userId]);
  }

  async listOrgs(): Promise<OrgRow[]> {
    const { users, orgs } = await this.loadRows();
    return orgs
      .map((org) => {
        const members = users.filter(
          (user) =>
            linkedIds(user, "Claude Paying Orgs").includes(org.id) &&
            !user.fields["account deactivated"],
        );
        return {
          id: org.id,
          name: (org.fields["Paid From"] as string | undefined) ?? org.id,
          hcbSourceOrg: org.fields["HCB Source Org"] as string | undefined,
          memberCount: members.length,
          monthlyUsd: members.reduce(
            (sum, user) => sum + seatPrice(Boolean(user.fields["premium"])),
            0,
          ),
        };
      })
      .sort((a, b) => b.memberCount - a.memberCount);
  }

  async getStatus(): Promise<BotStatus> {
    const lastRun = await readLastBillingRun();
    const { status: runtime } = await import("../../modules/status");
    return {
      lastPollAt: runtime.lastPollAt?.toISOString(),
      lastPollError: runtime.lastPollError,
      lastDailyCheckAt: runtime.lastDailyCheckAt?.toISOString(),
      lastDailyCheckError: runtime.lastDailyCheckError,
      mode: describeMode(),
      dataSource: "airtable",
      startedAt: startedAt.toISOString(),
      lastBillingRunAt: lastRun?.toISOString(),
      nextBillingRunAt: lastRun
        ? new Date(lastRun.getTime() + BILLING_INTERVAL_MS).toISOString()
        : undefined,
      config: [
        { label: "Standard seat", value: `$${SEAT_PRICE_USD}/mo` },
        { label: "Premium seat", value: `$${PREMIUM_SEAT_PRICE_USD}/mo` },
        {
          label: "Late notice one after",
          value: `${LATE_ONE_AFTER_DAYS} days`,
        },
        { label: "Users table", value: CLAUDE_USERS_TABLE },
        { label: "Orgs table", value: ORGS_TABLE },
        { label: "Payments table", value: PAYMENTS_TABLE },
      ],
    };
  }
}
