import { describe, expect, test } from "bun:test";
import { LongTermService } from "../dashboard/server/longTerm";
import {
  LongTermStore,
  buildConfirmationPhrase,
  coversMonth,
  findPlanPayment,
  isLocked,
  listCoveredMonths,
} from "../modules/longTerm";
import { createMemoryTables } from "./memoryTables";

function setup() {
  const store = new LongTermStore(createMemoryTables());
  const service = new LongTermService(
    store,
    async () => ({
      email: "ada@hackclub.com",
      premium: false,
      deactivated: false,
    }),
    async () => "https://hcb.hackclub.com/donations/start/hq",
  );
  return { store, service };
}

describe("long-term plans", () => {
  test("covers months across a year boundary", () =>
    expect(listCoveredMonths("November 2026", 3)).toEqual([
      "November 2026",
      "December 2026",
      "January 2027",
    ]));

  test("needs the exact phrase", async () => {
    const { service } = setup();
    await expect(service.start("recA", 6, "yes")).rejects.toThrow("exactly");
    await expect(
      service.start("recA", 3, buildConfirmationPhrase(3)),
    ).rejects.toThrow("6 or 12");
  });

  test("locks only once paid", async () => {
    const { store, service } = setup();
    const status = await service.start("recA", 6, buildConfirmationPhrase(6));
    expect(status.pending).toMatchObject({ amountUsd: 48, months: 6 });
    expect(await service.isLocked("recA")).toBe(false);

    const [plan] = await store.listPlans();
    const startMonth = new Date().toLocaleString("en-US", {
      month: "long",
      year: "numeric",
    });
    await store.markPaid(plan!.id, {
      startMonth,
      paidDate: "2026-12-24",
      txnId: "txn_1",
    });
    expect(await service.isLocked("recA")).toBe(true);
    await expect(
      service.start("recA", 12, buildConfirmationPhrase(12)),
    ).rejects.toThrow("already");
    await service.cancel("recA");
    expect(await store.listPlans()).toHaveLength(1);
  });

  test("unlocks after the last month and matches only its own payment", () => {
    const plan = {
      id: "1",
      code: "LT-AB12",
      userId: "recA",
      months: 6,
      premium: false,
      amountUsd: 48,
      startMonth: "January 2027",
      paidDate: "2027-01-02",
    };
    expect(coversMonth(plan, "June 2027")).toBe(true);
    expect(coversMonth(plan, "July 2027")).toBe(false);
    expect(isLocked(plan, new Date(2027, 5, 30))).toBe(true);
    expect(isLocked(plan, new Date(2027, 6, 1))).toBe(false);
    const payment = {
      id: "t",
      date: "2027-01-02",
      amountCents: 4800,
      text: "LT-AB12",
    };
    expect(findPlanPayment(plan, [payment])?.id).toBe("t");
    expect(
      findPlanPayment(plan, [{ ...payment, amountCents: 800 }]),
    ).toBeUndefined();
    expect(
      findPlanPayment(plan, [{ ...payment, text: "LT-AB123" }]),
    ).toBeUndefined();
  });
});
