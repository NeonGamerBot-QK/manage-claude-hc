/**
 * HCB API calls made with a *member's own* OAuth login (not the bot's). The member's token lives
 * in AutopayStore; a 401 triggers a refresh (HCB rotates refresh tokens), and a failed refresh
 * flags the account as needing a reconnect.
 */
import type { HcbOrgOption } from "../dashboard/types";
import { HCB_BASE, getHcbClient, refreshCreds } from "./hcbCreds";
import type { AutopayStore } from "./autopayStore";

/** The member's HCB login no longer works and they have to sign in to HCB again. */
export class HcbReconnectError extends Error {}

/** HCB understood the request and refused it (e.g. insufficient balance, not allowed to transfer). */
export class HcbRefusedError extends Error {}

export interface CreatedTransfer {
  id: string;
  /** HCB's own state: "pending" (under review), "completed", "rejected", ... */
  status: string;
  outgoingTransactionId?: string;
}

/** HCB transfer states that mean the money will not move. */
const FAILED_TRANSFER_STATES = new Set([
  "rejected",
  "errored",
  "failed",
  "canceled",
  "cancelled",
]);

export function isFailedTransferStatus(status: string): boolean {
  return FAILED_TRANSFER_STATES.has(status.toLowerCase());
}

// Calls that 401 together must share one refresh, because a rotated refresh token can't be used twice.
const refreshesInFlight = new Map<string, Promise<void>>();

export class MemberHcbClient {
  constructor(private readonly store: AutopayStore) {}

  private async refresh(userId: string): Promise<void> {
    const client = getHcbClient();
    const account = await this.store.getAccount(userId);
    if (!client || !account)
      throw new HcbReconnectError("No stored HCB login.");
    try {
      const next = await refreshCreds({
        ...client,
        accessToken: account.accessToken,
        refreshToken: account.refreshToken,
      });
      await this.store.saveTokens(userId, next);
    } catch (error) {
      await this.store.setNeedsReconnect(userId, true);
      throw new HcbReconnectError(
        `HCB login expired (${error instanceof Error ? error.message : error}).`,
      );
    }
  }

  private async send(
    userId: string,
    path: string,
    init: { method?: string; body?: unknown },
  ): Promise<Response> {
    const account = await this.store.getAccount(userId);
    if (!account) throw new HcbReconnectError("No stored HCB login.");
    if (account.needsReconnect)
      throw new HcbReconnectError("The HCB login needs to be reconnected.");
    const call = (token: string) =>
      fetch(`${HCB_BASE}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(init.body !== undefined
            ? { "Content-Type": "application/json" }
            : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      });

    let response = await call(account.accessToken);
    if (response.status === 401) {
      let pending = refreshesInFlight.get(userId);
      if (!pending) {
        pending = this.refresh(userId).finally(() =>
          refreshesInFlight.delete(userId),
        );
        refreshesInFlight.set(userId, pending);
      }
      await pending;
      response = await call((await this.store.getAccount(userId))!.accessToken);
    }
    if (response.status === 401) {
      await this.store.setNeedsReconnect(userId, true);
      throw new HcbReconnectError("HCB rejected the stored login.");
    }
    return response;
  }

  private async json(
    userId: string,
    path: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<any> {
    const response = await this.send(userId, path, init);
    if (!response.ok) {
      const body = (await response.json().catch(() => undefined)) as
        | { error?: string; messages?: string[] }
        | undefined;
      const detail =
        body?.messages?.join("; ") ?? body?.error ?? response.statusText;
      // 4xx = HCB said no; 5xx = HCB is broken, which is not the member's fault but still a failed pull.
      throw new HcbRefusedError(`HCB ${response.status}: ${detail}`);
    }
    return response.json();
  }

  /** The member's HCB display name, to show "connected as …". Undefined if the lookup fails. */
  async getUserName(userId: string): Promise<string | undefined> {
    try {
      return ((await this.json(userId, "/user")) as { name?: string }).name;
    } catch {
      return undefined;
    }
  }

  /**
   * Organizations where the member is a manager, with balances where HCB shares them. HCB only
   * lets managers send transfers. An org whose role can't be read is left out.
   */
  async listOrgs(userId: string): Promise<HcbOrgOption[]> {
    const me = (await this.json(userId, "/user")) as { id: string };
    const orgs = (await this.json(
      userId,
      "/user/organizations?expand=balance_cents",
    )) as { id: string; name: string; slug: string; balance_cents?: number }[];
    const managed = await Promise.all(
      orgs.map(async (org) => {
        try {
          // The list doesn't carry roles; only the single-org view includes its members.
          const detail = (await this.json(
            userId,
            `/organizations/${encodeURIComponent(org.id)}?expand=users`,
          )) as { users?: { id: string; role: string }[] };
          return detail.users?.some(
            (member) => member.id === me.id && member.role === "manager",
          );
        } catch (error) {
          if (error instanceof HcbReconnectError) throw error;
          console.warn(
            `[autopay] couldn't read the role in ${org.slug}:`,
            error,
          );
          return false;
        }
      }),
    );
    return orgs
      .filter((_, index) => managed[index])
      .map((org) => ({
        id: org.id,
        name: org.name,
        slug: org.slug,
        balanceCents: org.balance_cents,
      }));
  }

  /** Sends money from one of the member's orgs to another org, as the member. */
  async createTransfer(
    userId: string,
    input: {
      fromOrgId: string;
      toOrgSlug: string;
      name: string;
      amountCents: number;
    },
  ): Promise<CreatedTransfer> {
    const result = (await this.json(
      userId,
      `/organizations/${encodeURIComponent(input.fromOrgId)}/transfers`,
      {
        method: "POST",
        body: {
          to_organization_id: input.toOrgSlug,
          name: input.name,
          amount_cents: input.amountCents,
        },
      },
    )) as { id: string; status?: string; outgoing_transaction_id?: string };
    return {
      id: result.id,
      status: result.status ?? "pending",
      outgoingTransactionId: result.outgoing_transaction_id,
    };
  }

  /** Looks up how a transfer we created is doing, via the transaction it produced. */
  async getTransferStatus(
    userId: string,
    outgoingTransactionId: string,
  ): Promise<string> {
    const tx = (await this.json(
      userId,
      `/transactions/${encodeURIComponent(outgoingTransactionId)}`,
    )) as { transfer?: { status?: string }; declined?: boolean };
    if (tx.declined) return "rejected";
    return tx.transfer?.status ?? "pending";
  }
}
