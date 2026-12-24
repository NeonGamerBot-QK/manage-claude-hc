import type {
  AutopayAttemptRow,
  AutopayConfigInput,
  AutopayService,
  AutopayStatus,
  HcbOrgOption,
} from "../types";

const DEMO_ORGS: HcbOrgOption[] = [
  {
    id: "org_demo1",
    name: "Demo Robotics Club",
    slug: "demo-robotics",
    balanceCents: 125_00,
  },
  {
    id: "org_demo2",
    name: "Demo Hackathon",
    slug: "demo-hack",
    balanceCents: 3_00,
  },
];

interface DemoAccount {
  sourceOrgId?: string;
  enabled: boolean;
  failures: number;
  attempts: AutopayAttemptRow[];
}

/**
 * In-memory stand-in for member auto-pay, used by demo mode so the Auto-pay page can be clicked
 * through with no HCB, encryption key or real money. The "Demo Hackathon" org has too little
 * balance, so enabling auto-pay on it records a declined attempt (three of them = deactivated).
 */
export class DemoAutopay implements AutopayService {
  private readonly accounts = new Map<string, DemoAccount>();

  /** Pretends the member finished the HCB OAuth approval. */
  connect(userId: string): void {
    this.accounts.set(
      userId,
      this.accounts.get(userId) ?? {
        enabled: false,
        failures: 0,
        attempts: [],
      },
    );
  }

  async getStatus(userId: string): Promise<AutopayStatus> {
    const account = this.accounts.get(userId);
    const org = DEMO_ORGS.find(
      (candidate) => candidate.id === account?.sourceOrgId,
    );
    return {
      available: true,
      connected: Boolean(account),
      hcbUserName: account && "Demo Member",
      sourceOrgId: org?.id,
      sourceOrgName: org?.name,
      enabled: Boolean(account?.enabled),
      needsReconnect: false,
      failuresThisMonth: account?.failures ?? 0,
      maxFailures: 3,
      attempts: [...(account?.attempts ?? [])].reverse(),
    };
  }

  async listOrgs(): Promise<HcbOrgOption[]> {
    return DEMO_ORGS;
  }

  async configure(
    userId: string,
    input: AutopayConfigInput,
  ): Promise<AutopayStatus> {
    const account = this.accounts.get(userId);
    const org = DEMO_ORGS.find(
      (candidate) => candidate.id === input.sourceOrgId,
    );
    if (!account) throw new Error("Connect HCB first.");
    if (!org) throw new Error("That HCB organization isn't one of yours.");
    account.sourceOrgId = org.id;
    account.enabled = input.enabled;
    if (input.enabled) {
      const month = new Date().toLocaleString("en-US", {
        month: "long",
        year: "numeric",
      });
      const declined = (org.balanceCents ?? 0) < 800;
      if (declined) account.failures++;
      account.attempts.push({
        month,
        at: new Date().toISOString(),
        outcome: declined ? "declined" : "settled",
        detail: declined ? "HCB 422: insufficient balance (demo)" : undefined,
      });
    }
    return this.getStatus(userId);
  }

  async disconnect(userId: string): Promise<void> {
    this.accounts.delete(userId);
  }
}
