/**
 * Shapes shared by the dashboard server and its React frontend. Everything here is plain JSON
 * (dates are ISO strings) so it can cross the /api boundary untouched.
 */

/** Where a person stands for the current month's bill. */
export type BillingState = "paid" | "unpaid" | "lateOne" | "lateTwo" | "deactivated" | "noRecord";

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
}

/** What a regular person sees about themselves (mirrors the Slack Home tab): their own bills only. */
export interface PersonView {
    userId: string;
    email: string;
    amountDueMonthly: number;
    deactivated: boolean;
    /** Most recent month first, capped to the last six. */
    entries: Pick<PaymentRow, "id" | "month" | "paid" | "paymentDate" | "txnId" | "lateOne" | "lateTwo" | "demoted" | "code">[];
}

export interface BotStatus {
    mode: "live" | "dry-run" | "dry-run-2" | "test" | "demo";
    dataSource: "airtable" | "demo";
    startedAt: string;
    lastBillingRunAt?: string;
    nextBillingRunAt?: string;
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
    createInvite(input: NewInviteInput): Promise<{ paymentCode: string; amountUsd: number }>;
    cancelInvite(paymentRecordId: string): Promise<void>;
    listOrgs(): Promise<OrgRow[]>;
    /** Fuzzy search of the Slack workspace by name, handle or email, for picking a Slack ID. */
    searchSlackUsers(query: string): Promise<SlackUserMatch[]>;
    getStatus(): Promise<BotStatus>;
}
