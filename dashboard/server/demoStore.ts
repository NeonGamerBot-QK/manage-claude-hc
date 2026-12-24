import type {
    BotStatus, DashboardStore, Identity, InviteRow, NewInviteInput, OrgRow, Overview, OverviewStats, PaymentInstructions, PaymentPatch, PaymentRow, PersonView, SlackUserMatch, UserPatch, UserRow,
} from "../types";
import { buildOverview, buildPersonView, currentMonthLabel, deriveBillingState, matchIdentity } from "./derive";

const DEMO_SLACK_MEMBERS: SlackUserMatch[] = [
    { id: "U0DEMO001", name: "Joaquin Schere", displayName: "guac", email: "joaquin@example.com" },
    { id: "U0DEMO002", name: "Amber Lee", displayName: "amber", email: "amber@example.com" },
    { id: "U0DEMO003", name: "Max Goldberg-Spar", displayName: "max", email: "max@example.com" },
];

const SEAT_PRICE_USD = 8;
const PREMIUM_SEAT_PRICE_USD = 40;

interface DemoUser {
    id: string;
    email: string;
    slackId?: string;
    premium: boolean;
    deactivated: boolean;
    hasClaudeUuid: boolean;
    orgId: string;
}

const DEMO_ORGS = [
    { id: "org1", name: "Hack Club HQ", hcbSourceOrg: "hq" },
    { id: "org2", name: "Hack Club Clubs Team", hcbSourceOrg: "clubs" },
    { id: "org3", name: "Hackatime", hcbSourceOrg: "hackatime" },
    { id: "org4", name: "Personal donations", hcbSourceOrg: undefined },
];

const DEMO_NAMES = [
    "ada", "linus", "grace", "alan", "margaret", "dennis", "ken", "barbara", "tim", "radia",
    "guido", "yukihiro", "bjarne", "anders", "brendan", "evan", "sofia", "mira", "kai", "juno",
    "iris", "theo", "nora", "felix", "ines", "omar", "lena", "hugo", "zara", "ravi",
];

/** Last N month labels ending with the current month, oldest first. */
function recentMonthLabels(count: number): string[] {
    const now = new Date();
    return Array.from({ length: count }, (_, index) => {
        const date = new Date(now.getFullYear(), now.getMonth() - (count - 1 - index), 1);
        return currentMonthLabel(date);
    });
}

/**
 * In-memory fake of the Airtable data, so the dashboard runs end-to-end (including edits) when
 * no Airtable credentials are configured. Edits live until the server restarts.
 */
export class DemoStore implements DashboardStore {
    private users: DemoUser[];
    private payments: PaymentRow[] = [];
    private invites: InviteRow[] = [];
    private readonly startedAt = new Date();

    constructor() {
        this.users = DEMO_NAMES.map((name, index) => ({
            id: `usr${index}`,
            email: `${name}@hackclub.com`,
            slackId: index % 7 === 6 ? undefined : `U0${String(index).padStart(2, "0")}ABCD`,
            premium: index % 9 === 0,
            deactivated: index === 11 || index === 23,
            hasClaudeUuid: index % 5 !== 4,
            orgId: DEMO_ORGS[index % DEMO_ORGS.length]!.id,
        }));

        const months = recentMonthLabels(6);
        let counter = 0;
        for (const [monthIndex, month] of months.entries()) {
            const isCurrent = monthIndex === months.length - 1;
            // The roster grows over time, so older months have fewer records.
            for (const user of this.users.slice(0, 18 + monthIndex * 2)) {
                counter++;
                const paid = isCurrent ? counter % 3 !== 0 : counter % 11 !== 0;
                this.payments.push({
                    id: `pay${counter}`,
                    month,
                    personId: user.id,
                    personEmail: user.email,
                    amountUsd: user.premium ? PREMIUM_SEAT_PRICE_USD : SEAT_PRICE_USD,
                    paid,
                    paymentDate: paid ? new Date(Date.now() - (months.length - monthIndex) * 30 * 86_400_000).toISOString().slice(0, 10) : undefined,
                    txnId: paid ? `txn_${(counter * 7919).toString(36)}` : undefined,
                    lateOne: !paid && counter % 2 === 0,
                    lateTwo: !paid && counter % 4 === 0,
                    demoted: false,
                    code: String(1000 + ((counter * 37) % 9000)),
                    createdAt: new Date(Date.now() - (months.length - monthIndex) * 30 * 86_400_000).toISOString(),
                });
            }
        }

        this.invites = [
            {
                paymentRecordId: "inv1", userId: "usrinv1", code: "INV4821", email: "newperson@example.com", slackId: "U0NEW1",
                premium: false, orgName: DEMO_ORGS[0]!.name, amountUsd: SEAT_PRICE_USD, createdAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
            },
            {
                paymentRecordId: "inv2", userId: "usrinv2", code: "INV9034", email: "staff@example.com", slackId: undefined,
                premium: true, orgName: DEMO_ORGS[1]!.name, amountUsd: PREMIUM_SEAT_PRICE_USD, createdAt: new Date(Date.now() - 5 * 86_400_000).toISOString(),
            },
        ];
    }

    private orgName(orgId: string): string {
        return DEMO_ORGS.find((org) => org.id === orgId)?.name ?? orgId;
    }

    private currentPaymentFor(userId: string): PaymentRow | undefined {
        const month = currentMonthLabel();
        return this.payments.find((payment) => payment.personId === userId && payment.month === month);
    }

    private toUserRow(user: DemoUser): UserRow {
        const payment = this.currentPaymentFor(user.id);
        return {
            id: user.id,
            email: user.email,
            slackId: user.slackId,
            premium: user.premium,
            deactivated: user.deactivated,
            hasClaudeUuid: user.hasClaudeUuid,
            orgIds: [user.orgId],
            orgNames: [this.orgName(user.orgId)],
            monthlyUsd: user.premium ? PREMIUM_SEAT_PRICE_USD : SEAT_PRICE_USD,
            billingState: deriveBillingState(payment, user.deactivated),
            paymentCode: payment?.code,
        };
    }

    async getOverview(): Promise<Overview> {
        return buildOverview(await this.listUsers(), this.payments, this.invites.length, { balanceUsd: 412.5, anthropicChargedUsd: 288 });
    }

    async listUsers(): Promise<UserRow[]> {
        return this.users.map((user) => this.toUserRow(user)).sort((a, b) => a.email.localeCompare(b.email));
    }

    async getPersonView(userId: string): Promise<PersonView> {
        const user = this.users.find((candidate) => candidate.id === userId);
        if (!user) throw new Error(`No Claude user with id ${userId}.`);
        return buildPersonView(this.toUserRow(user), this.payments);
    }

    async findUserId(identity: Identity): Promise<string | undefined> {
        return matchIdentity(this.users, identity);
    }

    async getPublicStats(): Promise<OverviewStats> {
        return (await this.getOverview()).stats;
    }

    async getPaymentInstructions(userId: string): Promise<PaymentInstructions | undefined> {
        const user = this.users.find((candidate) => candidate.id === userId);
        const payment = this.currentPaymentFor(userId);
        if (!user || !payment || payment.paid || !payment.code) return undefined;
        const code = `PAY-${payment.code}`;
        const amountUsd = user.premium ? PREMIUM_SEAT_PRICE_USD : SEAT_PRICE_USD;
        return {
            amountUsd, code,
            donationUrl: `https://hcb.hackclub.com/donations/start/hq-claude-clearinghouse?amount=${amountUsd * 100}&message=${code}`,
            transferUrl: `https://hcb.hackclub.com/disbursements/new?amount=${amountUsd * 100}&message=${code}&transfer_type=payment`,
        };
    }

    async updateUser(id: string, patch: UserPatch): Promise<UserRow> {
        const user = this.users.find((candidate) => candidate.id === id);
        if (!user) throw new Error(`No Claude user with id ${id}.`);
        if (patch.premium !== undefined) user.premium = patch.premium;
        if (patch.deactivated !== undefined) user.deactivated = patch.deactivated;
        if (patch.slackId !== undefined) user.slackId = patch.slackId || undefined;
        return this.toUserRow(user);
    }

    async deleteUser(id: string): Promise<void> {
        if (!this.users.some((user) => user.id === id)) throw new Error(`No Claude user with id ${id}.`);
        this.users = this.users.filter((user) => user.id !== id);
        this.payments = this.payments.filter((payment) => payment.personId !== id);
    }

    async listPayments(): Promise<PaymentRow[]> {
        return [...this.payments].reverse();
    }

    async updatePayment(id: string, patch: PaymentPatch): Promise<PaymentRow> {
        const payment = this.payments.find((candidate) => candidate.id === id);
        if (!payment) throw new Error(`No payment record with id ${id}.`);
        if (patch.paid !== undefined) {
            payment.paid = patch.paid;
            payment.paymentDate = patch.paid ? (patch.paymentDate ?? new Date().toISOString().slice(0, 10)) : undefined;
            if (!patch.paid) payment.txnId = undefined;
        }
        if (patch.txnId !== undefined) payment.txnId = patch.txnId || undefined;
        if (patch.lateOne !== undefined) payment.lateOne = patch.lateOne;
        if (patch.lateTwo !== undefined) payment.lateTwo = patch.lateTwo;
        if (patch.demoted !== undefined) payment.demoted = patch.demoted;
        return payment;
    }

    async listInvites(): Promise<InviteRow[]> {
        return [...this.invites];
    }

    async createInvite(input: NewInviteInput): Promise<{ paymentCode: string; amountUsd: number }> {
        const amountUsd = input.premium ? PREMIUM_SEAT_PRICE_USD : SEAT_PRICE_USD;
        const code = `INV${1000 + Math.floor(Math.random() * 9000)}`;
        this.invites.push({
            paymentRecordId: `inv${Date.now()}`, userId: `usrinv${Date.now()}`, code, email: input.email, slackId: input.slackId,
            premium: input.premium, orgName: this.orgName(input.orgId), amountUsd, createdAt: new Date().toISOString(),
        });
        return { paymentCode: code, amountUsd };
    }

    async searchSlackUsers(query: string): Promise<SlackUserMatch[]> {
        // Demo mode has no Slack workspace, so search a few made-up members with the real matcher.
        const { fuzzyFilterSlackUsers } = await import("../../modules/slackDirectory");
        return fuzzyFilterSlackUsers(DEMO_SLACK_MEMBERS, query);
    }

    async cancelInvite(paymentRecordId: string): Promise<void> {
        if (!this.invites.some((invite) => invite.paymentRecordId === paymentRecordId)) throw new Error("No such pending invite.");
        this.invites = this.invites.filter((invite) => invite.paymentRecordId !== paymentRecordId);
    }

    async listOrgs(): Promise<OrgRow[]> {
        return DEMO_ORGS.map((org) => {
            const members = this.users.filter((user) => user.orgId === org.id && !user.deactivated);
            return {
                id: org.id,
                name: org.name,
                hcbSourceOrg: org.hcbSourceOrg,
                memberCount: members.length,
                monthlyUsd: members.reduce((sum, user) => sum + (user.premium ? PREMIUM_SEAT_PRICE_USD : SEAT_PRICE_USD), 0),
            };
        });
    }

    async getStatus(): Promise<BotStatus> {
        return {
            mode: "demo",
            dataSource: "demo",
            startedAt: this.startedAt.toISOString(),
            lastBillingRunAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
            nextBillingRunAt: new Date(Date.now() + 4 * 86_400_000).toISOString(),
            config: [
                { label: "Standard seat", value: `$${SEAT_PRICE_USD}/mo` },
                { label: "Premium seat", value: `$${PREMIUM_SEAT_PRICE_USD}/mo` },
                { label: "Data source", value: "In-memory demo data (set AIRTABLE_API_KEY + AIRTABLE_BASE for real data)" },
            ],
        };
    }
}
