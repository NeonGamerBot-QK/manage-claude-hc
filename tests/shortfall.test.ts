import { describe, expect, test } from "bun:test";
import { isInsufficientFunds, reportShortfall } from "../modules/shortfall";

const shortfall = {
  userId: "recA",
  email: "ada@hackclub.com",
  detail: "HCB 400: You don't have enough money to make this disbursement.",
};

describe("shortfall", () => {
  test("recognises only a lack of money", () => {
    expect(isInsufficientFunds(shortfall.detail)).toBe(true);
    expect(isInsufficientFunds("HCB 403: not allowed")).toBe(false);
  });

  test("ticks the user and DMs the admin", async () => {
    const flagged: string[] = [];
    const dms: string[] = [];
    await reportShortfall(shortfall, {
      flagUser: async (id) => void flagged.push(id),
      dmAdmin: async (text) => void dms.push(text),
    });
    expect(flagged).toEqual(["recA"]);
    expect(dms[0]).toContain("ada@hackclub.com");
  });

  test("still DMs when ticking fails", async () => {
    const dms: string[] = [];
    await reportShortfall(shortfall, {
      flagUser: async () => {
        throw new Error("airtable down");
      },
      dmAdmin: async (text) => void dms.push(text),
    });
    expect(dms[0]).toContain("by hand");
  });
});
