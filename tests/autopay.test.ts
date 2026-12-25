import { beforeEach, describe, expect, test } from "bun:test";
import { AUTOPAY_MAX_FAILURES, AUTOPAY_RETRY_GAP_MS } from "../modules/config";
import { AutopayStore, SecretBox } from "../modules/autopayStore";
import { createMemoryTables } from "./memoryTables";
import {
  buildTransferName,
  runAutopayCycle,
  type AutopayDeps,
} from "../modules/autopay";
import { HcbRefusedError } from "../modules/autopayHcb";

const MONTH = "November 2026";
const USER = "recUser1";

describe("SecretBox", () => {
  test("round-trips and uses a fresh IV each time", async () => {
    const box = new SecretBox("passphrase");
    const first = await box.seal("hcb-token");
    expect(first).not.toContain("hcb-token");
    expect(await box.seal("hcb-token")).not.toBe(first);
    expect(await box.open(first)).toBe("hcb-token");
  });
  test("refuses a different key or tampered data", async () => {
    const sealed = await new SecretBox("one").seal("secret");
    await expect(new SecretBox("two").open(sealed)).rejects.toThrow();
    const bytes = Buffer.from(sealed, "base64");
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
    await expect(
      new SecretBox("one").open(bytes.toString("base64")),
    ).rejects.toThrow();
  });
});

describe("AutopayStore", () => {
  test("keeps tokens encrypted at rest but readable through the API", async () => {
    const store = new AutopayStore(createMemoryTables(), new SecretBox("k"));
    await store.saveLogin(USER, {
      accessToken: "access-1",
      refreshToken: "refresh-1",
      hcbUserName: "Ada",
    });
    await store.setSource(USER, {
      orgId: "org_1",
      orgName: "My Club",
      enabled: true,
    });
    const account = await store.getAccount(USER);
    expect(account).toMatchObject({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      sourceOrgId: "org_1",
      enabled: true,
      hcbUserName: "Ada",
    });
    expect(
      (await store.listEnabledAccounts()).map((row) => row.userId),
    ).toEqual([USER]);
  });
  test("reconnecting keeps the org choice and clears needs-reconnect", async () => {
    const store = new AutopayStore(createMemoryTables(), new SecretBox("k"));
    await store.saveLogin(USER, { accessToken: "a", refreshToken: "r" });
    await store.setSource(USER, {
      orgId: "org_1",
      orgName: "Club",
      enabled: true,
    });
    await store.setNeedsReconnect(USER, true);
    await store.saveLogin(USER, { accessToken: "a2", refreshToken: "r2" });
    expect(await store.getAccount(USER)).toMatchObject({
      accessToken: "a2",
      sourceOrgId: "org_1",
      enabled: true,
      needsReconnect: false,
    });
  });
});

/** Engine harness: fake HCB, billing and Slack, with a clock the test controls. */
function harness(
  options: {
    transferStatus?: () => Promise<string>;
    createTransfer?: () => Promise<{
      id: string;
      status: string;
      outgoingTransactionId?: string;
    }>;
  } = {},
) {
  const store = new AutopayStore(createMemoryTables(), new SecretBox("k"));
  const state = {
    now: new Date("2026-11-02T12:00:00Z"),
    paid: false,
    deactivated: false,
  };
  const log = {
    shortfalls: [] as string[],
    transfers: [] as {
      name: string;
      amountCents: number;
      fromOrgId: string;
      toOrgSlug: string;
    }[],
    dms: [] as string[],
    deactivations: [] as string[],
  };
  const deps: AutopayDeps = {
    store,
    hcb: {
      createTransfer: async (_userId, input) => {
        log.transfers.push(input);
        return (
          options.createTransfer ??
          (async () => ({
            id: `xfer${log.transfers.length}`,
            status: "pending",
            outgoingTransactionId: `txn${log.transfers.length}`,
          }))
        )();
      },
      getTransferStatus: options.transferStatus ?? (async () => "pending"),
    },
    getTarget: async () => ({
      email: "ada@hackclub.com",
      slackId: "U1",
      deactivated: state.deactivated,
      month: MONTH,
      paid: state.paid,
      amountCents: 800,
      paymentCode: "1234",
    }),
    deactivate: async (userId, reason) => {
      log.deactivations.push(`${userId}: ${reason}`);
      state.deactivated = true;
    },
    dmUser: async (_slackId, text) => {
      log.dms.push(text);
    },
    reportShortfall: async ({ detail }) => {
      log.shortfalls.push(detail);
    },
    now: () => state.now,
  };
  const advance = (ms: number) => {
    state.now = new Date(state.now.getTime() + ms);
  };
  return { store, state, log, deps, advance };
}

async function enrol(store: AutopayStore) {
  await store.saveLogin(USER, { accessToken: "a", refreshToken: "r" });
  await store.setSource(USER, {
    orgId: "org_src",
    orgName: "Source Org",
    enabled: true,
  });
}

describe("auto-pay engine", () => {
  let env: ReturnType<typeof harness>;
  beforeEach(async () => {
    env = harness();
    await enrol(env.store);
  });

  test("pulls the seat price with the PAY- code in the memo", async () => {
    await runAutopayCycle(env.deps, false);
    expect(env.log.transfers).toEqual([
      {
        fromOrgId: "org_src",
        toOrgSlug: "hq-claude-clearinghouse",
        name: buildTransferName(MONTH, "1234"),
        amountCents: 800,
      },
    ]);
    expect(env.log.transfers[0]!.name).toContain("PAY-1234");
  });

  test("never sends a second transfer while the first is pending or settled", async () => {
    await runAutopayCycle(env.deps, false);
    env.advance(AUTOPAY_RETRY_GAP_MS * 5);
    await runAutopayCycle(env.deps, false);
    expect(env.log.transfers).toHaveLength(1);

    const done = harness({ transferStatus: async () => "completed" });
    await enrol(done.store);
    await runAutopayCycle(done.deps, false);
    done.advance(AUTOPAY_RETRY_GAP_MS * 5);
    await runAutopayCycle(done.deps, false);
    await runAutopayCycle(done.deps, false);
    expect(done.log.transfers).toHaveLength(1);
    expect((await done.store.listAttempts(USER, MONTH))[0]!.outcome).toBe(
      "settled",
    );
  });

  test("skips people who already paid or are deactivated", async () => {
    env.state.paid = true;
    await runAutopayCycle(env.deps, false);
    env.state.paid = false;
    env.state.deactivated = true;
    await runAutopayCycle(env.deps, false);
    expect(env.log.transfers).toHaveLength(0);
  });

  test("a dry run moves no money and records nothing", async () => {
    await runAutopayCycle(env.deps, true);
    expect(env.log.transfers).toHaveLength(0);
    expect(await env.store.listAttempts(USER, MONTH)).toHaveLength(0);
  });
});

describe("three strikes", () => {
  const refusing = {
    createTransfer: async () => {
      throw new HcbRefusedError("HCB 422: insufficient balance");
    },
  };

  test("retries only after the gap, warns twice, then deactivates on the third failure", async () => {
    const env = harness(refusing);
    await enrol(env.store);

    await runAutopayCycle(env.deps, false);
    expect(env.log.transfers).toHaveLength(1);
    await runAutopayCycle(env.deps, false); // too soon: no retry
    expect(env.log.transfers).toHaveLength(1);
    expect(env.log.deactivations).toHaveLength(0);

    env.advance(AUTOPAY_RETRY_GAP_MS + 1000);
    await runAutopayCycle(env.deps, false);
    expect(env.log.transfers).toHaveLength(2);
    expect(env.log.deactivations).toHaveLength(0);
    expect(env.log.dms).toHaveLength(2);
    expect(env.log.dms.every((dm) => dm.includes("retry"))).toBe(true);

    env.advance(AUTOPAY_RETRY_GAP_MS + 1000);
    await runAutopayCycle(env.deps, false);
    expect(env.log.transfers).toHaveLength(AUTOPAY_MAX_FAILURES);
    expect(env.log.deactivations).toHaveLength(1);
    expect(env.log.deactivations[0]).toContain("insufficient balance");

    // Deactivated now: no further pulls or duplicate deactivations.
    env.advance(AUTOPAY_RETRY_GAP_MS * 3);
    await runAutopayCycle(env.deps, false);
    expect(env.log.transfers).toHaveLength(AUTOPAY_MAX_FAILURES);
    expect(env.log.deactivations).toHaveLength(1);
  });

  test("a transfer HCB accepts but later rejects counts as a failure", async () => {
    const env = harness({ transferStatus: async () => "rejected" });
    await enrol(env.store);
    await runAutopayCycle(env.deps, false); // submitted
    await runAutopayCycle(env.deps, false); // found rejected -> failure 1
    const attempts = await env.store.listAttempts(USER, MONTH);
    expect(attempts[0]!.outcome).toBe("declined");
    expect(env.log.dms).toHaveLength(1);

    env.advance(AUTOPAY_RETRY_GAP_MS + 1000);
    await runAutopayCycle(env.deps, false); // new transfer (submitted)
    await runAutopayCycle(env.deps, false); // rejected -> failure 2
    env.advance(AUTOPAY_RETRY_GAP_MS + 1000);
    await runAutopayCycle(env.deps, false); // third transfer
    await runAutopayCycle(env.deps, false); // rejected -> failure 3 -> deactivate
    expect(env.log.transfers).toHaveLength(3);
    expect(env.log.deactivations).toHaveLength(1);
  });

  test("finishes a deactivation that threw part-way on the next cycle", async () => {
    const env = harness(refusing);
    await enrol(env.store);
    let attemptsAtDeactivate = 0;
    const realDeactivate = env.deps.deactivate;
    env.deps.deactivate = async (...args) => {
      if (attemptsAtDeactivate++ === 0) throw new Error("airtable down");
      return realDeactivate(...args);
    };
    for (let round = 0; round < AUTOPAY_MAX_FAILURES; round++) {
      await runAutopayCycle(env.deps, false);
      env.advance(AUTOPAY_RETRY_GAP_MS + 1000);
    }
    expect(env.log.deactivations).toHaveLength(0);
    await runAutopayCycle(env.deps, false);
    expect(env.log.deactivations).toHaveLength(1);
    expect(env.log.transfers).toHaveLength(AUTOPAY_MAX_FAILURES);
  });
});

describe("shortfall reporting", () => {
  async function runFailing(message: string) {
    const env = harness({
      createTransfer: async () => {
        throw new HcbRefusedError(message);
      },
    });
    await enrol(env.store);
    await runAutopayCycle(env.deps, false);
    return env.log.shortfalls;
  }

  test("an autonomous pull without enough money is reported", async () => {
    expect(await runFailing("You don't have enough money")).toHaveLength(1);
  });
  test("other refusals are not", async () => {
    expect(await runFailing("HCB 403: not allowed")).toHaveLength(0);
  });
});
