/** Guards against one payment counting more than once, open dashboards and readable tokens. */
import { describe, expect, test } from "bun:test";
import { isDashboardLocked } from "../dashboard/server/auth";
import { findDonationMatch, findTransferMatch } from "../modules/billing";
import { openToken, sealToken } from "../modules/hcbCreds";
import { paymentCoversInvite, type PendingInvite } from "../modules/invites";
import { findPlanPayment, type LongTermPlan } from "../modules/longTerm";
import { findMonthlyDonation } from "../modules/monthlyDonation";
import { listPaymentCodes } from "../modules/paymentText";

const NOW = new Date().toISOString();
const MONTH = new Date().toLocaleString("en-US", {
  month: "long",
  year: "numeric",
});
const payee = { id: "recA", amountDueMonthly: 8 } as Parameters<
  typeof findDonationMatch
>[0];
const donation = {
  id: "don_1",
  amount_cents: 800,
  donor: { name: "Ada" },
  message: "Claude payment PAY-1111",
  date: NOW,
  recurring: false,
  refunded: false,
};
const transfer = {
  id: "txn_1",
  type: "transfer" as const,
  memo: "Claude PAY-1111",
  reason: "PAY-1111",
  amount_cents: 800,
  date: NOW,
  pending: false,
  tagIds: [],
};

describe("listPaymentCodes", () => {
  test("lists each code once, whatever its kind", () => {
    expect(
      listPaymentCodes("PAY-1111 PAY-1111 PAY-INV22 INV22 LT-AB12"),
    ).toEqual(["1111", "INV22", "LT-AB12"]);
  });
});

describe("monthly payment matching", () => {
  test("accepts one unused payment naming one code", () => {
    expect(findDonationMatch(payee, MONTH, [donation], "1111")?.id).toBe(
      "don_1",
    );
    expect(findTransferMatch(payee, MONTH, [transfer], "1111")?.id).toBe(
      "txn_1",
    );
  });

  test("rejects a payment listing several codes", () => {
    const message = "PAY-1111 PAY-2222";
    expect(
      findDonationMatch(payee, MONTH, [{ ...donation, message }], "1111"),
    ).toBeUndefined();
    expect(
      findTransferMatch(
        payee,
        MONTH,
        [{ ...transfer, reason: message }],
        "1111",
      ),
    ).toBeUndefined();
  });

  test("rejects a longer code that merely starts with yours", () => {
    const message = "PAY-11112";
    expect(
      findDonationMatch(payee, MONTH, [{ ...donation, message }], "1111"),
    ).toBeUndefined();
  });

  test("rejects used and refunded payments", () => {
    expect(
      findDonationMatch(payee, MONTH, [donation], "1111", new Set(["don_1"])),
    ).toBeUndefined();
    expect(
      findTransferMatch(payee, MONTH, [transfer], "1111", new Set(["txn_1"])),
    ).toBeUndefined();
    expect(
      findDonationMatch(
        payee,
        MONTH,
        [{ ...donation, refunded: true }],
        "1111",
      ),
    ).toBeUndefined();
  });

  test("rejects a monthly donor name tagged for several people", () => {
    const monthly = {
      ...donation,
      recurring: true,
      donor: { name: "Ada [SUB-recA] [SUB-recB]" },
    };
    expect(findMonthlyDonation([monthly], "recA", 800, MONTH)).toBeUndefined();
  });
});

describe("invite and long-term matching", () => {
  test("one seat's price can't cover two invites", () => {
    const invite = { paymentCode: "INV1111", premium: false } as PendingInvite;
    expect(paymentCoversInvite("PAY-INV1111", 800, invite)).toBe(true);
    expect(paymentCoversInvite("PAY-INV1111 PAY-INV2222", 800, invite)).toBe(
      false,
    );
  });

  test("one payment can't activate two plans", () => {
    const plan = { code: "LT-AAAA", amountUsd: 48 } as LongTermPlan;
    const payment = {
      id: "don_2",
      date: NOW,
      amountCents: 4800,
      text: "LT-AAAA",
    };
    expect(findPlanPayment(plan, [payment])?.id).toBe("don_2");
    expect(
      findPlanPayment(plan, [{ ...payment, text: "LT-AAAA LT-BBBB" }]),
    ).toBeUndefined();
    expect(
      findPlanPayment(plan, [payment], new Set(["don_2"])),
    ).toBeUndefined();
  });
});

describe("isDashboardLocked", () => {
  const login = { HCA_CLIENT_ID: "id", HCA_CLIENT_SECRET: "secret" };

  test("locks live data without a login", () => {
    expect(isDashboardLocked({}, false)).toBe(true);
    expect(isDashboardLocked({ HCA_CLIENT_ID: "id" }, false)).toBe(true);
  });

  test("stays open with a login, demo data or DASH_AUTH=off", () => {
    expect(isDashboardLocked(login, false)).toBe(false);
    expect(isDashboardLocked({}, true)).toBe(false);
    expect(isDashboardLocked({ DASH_AUTH: "off" }, false)).toBe(false);
  });
});

describe("HCB token encryption", () => {
  test("round-trips without storing the token", async () => {
    const sealed = await sealToken("secret-token", "key");
    expect(sealed).not.toContain("secret-token");
    expect(await openToken(sealed, "key")).toBe("secret-token");
  });

  test("still reads rows saved in plain text", async () => {
    expect(await openToken("old-token", "key")).toBe("old-token");
  });

  test("fails loudly without the key", async () => {
    const sealed = await sealToken("secret-token", "key");
    expect(openToken(sealed, "")).rejects.toThrow("AUTOPAY_ENCRYPTION_KEY");
  });
});
