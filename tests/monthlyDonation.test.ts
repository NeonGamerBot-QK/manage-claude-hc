import { describe, expect, test } from "bun:test";
import {
  buildMonthlyDonationUrl,
  findMonthlyDonation,
  hasActiveMonthlyDonation,
} from "../modules/monthlyDonation";

const charge = {
  id: "don_1",
  amount_cents: 800,
  donor: { name: "ada [SUB-recA]" },
  message: "",
  date: "2026-11-20T12:00:00Z",
  recurring: true,
  refunded: false,
};

describe("monthly donations", () => {
  test("builds a monthly link tagged with the person", () => {
    const url = new URL(
      buildMonthlyDonationUrl(
        "https://hcb.hackclub.com/donations/start/hq",
        "recA",
        "ada@hackclub.com",
        8,
      ),
    );
    expect(url.searchParams.get("monthly")).toBe("true");
    expect(url.searchParams.get("amount")).toBe("800");
    expect(url.searchParams.get("name")).toBe("ada [SUB-recA]");
  });

  test("matches a later charge that has no message", () => {
    expect(
      findMonthlyDonation([charge], "recA", 800, "November 2026")?.id,
    ).toBe("don_1");
    expect(
      findMonthlyDonation([charge], "recA", 800, "December 2026"),
    ).toBeUndefined();
  });

  test("ignores other people, wrong amounts, one-offs and refunds", () => {
    for (const other of [
      { ...charge, donor: { name: "ada [SUB-recB]" } },
      { ...charge, amount_cents: 4000 },
      { ...charge, recurring: false },
      { ...charge, refunded: true },
    ])
      expect(
        findMonthlyDonation([other], "recA", 800, "November 2026"),
      ).toBeUndefined();
  });

  test("stays active for about a month after a charge", () => {
    expect(
      hasActiveMonthlyDonation(
        [charge],
        "recA",
        800,
        new Date("2026-12-22T00:00:00Z"),
      ),
    ).toBe(true);
    expect(
      hasActiveMonthlyDonation(
        [charge],
        "recA",
        800,
        new Date("2027-01-10T00:00:00Z"),
      ),
    ).toBe(false);
  });
});
