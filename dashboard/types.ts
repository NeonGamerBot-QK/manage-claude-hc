/**
 * Shapes shared by the dashboard server and its React frontend. Everything here is plain JSON
 * (dates are ISO strings) so it can cross the /api boundary untouched.
 */

/** Where a person stands for the current month's bill. */
export type BillingState =
  | "paid"
  | "unpaid"
  | "lateOne"
  | "lateTwo"
  | "deactivated"
  | "noRecord";

export interface UserRow {
  id: string;
  email: string;
  slackId?: string;
  premium: boolean;
  deactivated: boolean;
  hasClaudeUuid: boolean;
  orgIds: string[];
  orgNames: string[];
  monthlyUsd: number;
  billingState: BillingState;
  /** PAY- code of this month's record, when one exists. */
  paymentCode?: string;
}

export interface PaymentRow {
  id: string;
  month: string;
  personId?: string;
  personEmail: string;
  amountUsd: number;
  paid: boolean;
  paymentDate?: string;
  txnId?: string;
  lateOne: boolean;
  lateTwo: boolean;
  demoted: boolean;
  code?: string;
  createdAt: string;
}

export interface InviteRow {
  paymentRecordId: string;
  userId: string;
  code: string;
  email: string;
  slackId?: string;
  premium: boolean;
  orgName: string;
  amountUsd: number;
  createdAt: string;
}

export interface OrgRow {
  id: string;
  name: string;
  hcbSourceOrg?: string;
  memberCount: number;
  monthlyUsd: number;
}

export interface MonthSummary {
  month: string;
  collectedUsd: number;
  expectedUsd: number;
  paidCount: number;
  totalCount: number;
}

export interface OverviewStats {
  month: string;
  seatsTotal: number;
  seatsPaid: number;
  premiumSeats: number;
  standardSeats: number;
  expectedUsd: number;
  collectedUsd: number;
  unpaidNotFlagged: number;
  unpaidLateOne: number;
  unpaidLateTwo: number;
  deactivatedPeople: number;
  pendingInvites: number;
  hcbBalanceUsd?: number;
  anthropicChargedUsd?: number;
  generatedAt: string;
}

export interface Overview {
  stats: OverviewStats;
  /** Oldest first, so charts read left to right. */
  history: MonthSummary[];
  /** People still owing this month, most escalated first. */
  needsAttention: UserRow[];
}

export interface CurrentUser {
  id: string;
  name?: string;
  email?: string;
  slackId?: string;
  /** Admins get the whole dashboard; members only get the self-service pages. */
  role: "admin" | "member";
}

/** Who is asking, as far as matching them to a Claude user goes. */
export interface Identity {
  email?: string;
  slackId?: string;
}

/** How a member can pay this month's bill by hand (the same links the Slack DMs carry). */
export interface PaymentInstructions {
  amountUsd: number;
  /** PAY- code to put in the HCB memo so the payment is matched automatically. */
  code: string;
  donationUrl: string;
  /** Same donation page in monthly (recurring) mode. */
  monthlyDonationUrl: string;
  transferUrl: string;
}

/** Everything the member "My Claude" page shows. */
export interface SelfView {
  /** Flagged and without working auto-pay: show the setup popup. */
  needsAutopaySetup?: boolean;
  /** False when no Claude user matches this login (by Slack ID or email). */
  linked: boolean;
  person?: PersonView;
  /** Present only while this month is unpaid and a PAY- code exists. */
  payInstructions?: PaymentInstructions;
}


/** One HCB organization the member can pull from. */
export interface HcbOrgOption {
  id: string;
  name: string;
  slug: string;
  balanceCents?: number;
}

export type AutopayAttemptOutcome =
  | "submitted"
  | "settled"
  | "declined"
  | "error";

export interface AutopayAttemptRow {
  month: string;
  at: string;
  outcome: AutopayAttemptOutcome;
  detail?: string;
}

/** A member's auto-pull setup, as shown on the "Auto-pay" page. */
export interface AutopayStatus {
  /** False when the server has no HCB client or encryption key configured. */
  available: boolean;
  connected: boolean;
  /** The HCB login's name, once connected. */
  hcbUserName?: string;
  sourceOrgId?: string;
  sourceOrgName?: string;
  enabled: boolean;
  /** The stored HCB login stopped working; the member must reconnect. */
  needsReconnect: boolean;
  /** Declined/failed pulls this month. Three deactivates the seat. */
  failuresThisMonth: number;
  maxFailures: number;
  /** Newest first, capped to the last few. */
  attempts: AutopayAttemptRow[];
}

export interface AutopayConfigInput {
  sourceOrgId: string;
  enabled: boolean;
}

/** Everything the member auto-pull routes need; the real one lives in modules/autopay.ts. */
export interface AutopayService {
  getStatus(userId: string): Promise<AutopayStatus>;
  listOrgs(userId: string): Promise<HcbOrgOption[]>;
  configure(userId: string, input: AutopayConfigInput): Promise<AutopayStatus>;
  disconnect(userId: string): Promise<void>;
}

/** What a regular person sees about themselves (mirrors the Slack Home tab): their own bills only. */
export interface PersonView {
  userId: string;
  email: string;
  amountDueMonthly: number;
  deactivated: boolean;
  /** Most recent month first, capped to the last six. */
  entries: Pick<
    PaymentRow,
    | "id"
    | "month"
    | "paid"
    | "paymentDate"
    | "txnId"
    | "lateOne"
    | "lateTwo"
    | "demoted"
    | "code"
  >[];
}

export interface BotStatus {
  mode: "live" | "dry-run" | "dry-run-2" | "test" | "demo";
  dataSource: "airtable" | "demo";
  startedAt: string;
  lastBillingRunAt?: string;
  nextBillingRunAt?: string;
  /** Last HCB poll and billing check, as /claude-status reports them (only known when the bot runs in this process). */
  lastPollAt?: string;
  lastPollError?: string;
  lastDailyCheckAt?: string;
  lastDailyCheckError?: string;
  config: { label: string; value: string }[];
}

export interface UserPatch {
  premium?: boolean;
  deactivated?: boolean;
  slackId?: string;
}

export interface PaymentPatch {
  paid?: boolean;
  paymentDate?: string;
  txnId?: string;
  lateOne?: boolean;
  lateTwo?: boolean;
  demoted?: boolean;
}

export interface NewInviteInput {
  email: string;
  /** Invitee's Slack ID; when omitted the server falls back to looking it up by email. */
  slackId?: string;
  orgId: string;
  premium: boolean;
}

/** Every operation the API exposes; the Airtable and demo stores both implement it. */
/** One Slack workspace member as shown in the Slack ID picker. */
export interface SlackUserMatch {
  id: string;
  /** Real name (falls back to the handle). */
  name: string;
  displayName: string;
  email?: string;
  avatarUrl?: string;
}

export interface DashboardStore {
  getOverview(): Promise<Overview>;
  listUsers(): Promise<UserRow[]>;
  /** The self-service view of one person, for the admin "view as user" preview. */
  getPersonView(userId: string): Promise<PersonView>;
  updateUser(id: string, patch: UserPatch): Promise<UserRow>;
  deleteUser(id: string): Promise<void>;
  listPayments(): Promise<PaymentRow[]>;
  updatePayment(id: string, patch: PaymentPatch): Promise<PaymentRow>;
  listInvites(): Promise<InviteRow[]>;
  createInvite(
    input: NewInviteInput,
  ): Promise<{ paymentCode: string; amountUsd: number }>;
  cancelInvite(paymentRecordId: string): Promise<void>;
  listOrgs(): Promise<OrgRow[]>;
  /** Fuzzy search of the Slack workspace by name, handle or email, for picking a Slack ID. */
  searchSlackUsers(query: string): Promise<SlackUserMatch[]>;
  getStatus(): Promise<BotStatus>;
  /** The Claude user matching a signed-in identity (Slack ID first, then email), if any. */
  findUserId(identity: Identity): Promise<string | undefined>;
  /** True when the member's "No Payment history" checkbox is ticked. */
  hasPaymentFlag(userId: string): Promise<boolean>;
  /** Aggregate, anonymous numbers any member may see (mirrors the Slack stats page). */
  getPublicStats(): Promise<OverviewStats>;
  /** How to pay this month by hand, or undefined if already paid / no PAY- code yet. */
  getPaymentInstructions(
    userId: string,
  ): Promise<PaymentInstructions | undefined>;
}

/** What the dev-mode test buttons show. */
export interface DevPreview {
  pull: {
    amountUsd: number;
    from: string;
    to: string;
    nameAndMemo: string;
    /** Set when auto-pay wouldn't pull right now. */
    skippedBecause?: string;
  };
  donation: {
    amountUsd: number;
    donorName: string;
    memo: string;
    url: string;
  };
}

/** The member's long-term plan page. */
export interface LongTermStatus {
  available: boolean;
  premium: boolean;
  options: { months: number; amountUsd: number; phrase: string }[];
  /** Confirmed but not paid yet. */
  pending?: LongTermSummary & { donationUrl: string; transferUrl: string };
  /** Paid and running: the plan type is locked. */
  active?: LongTermSummary & { startMonth: string; endMonth: string };
}

export interface LongTermSummary {
  months: number;
  amountUsd: number;
  premium: boolean;
  code: string;
}
