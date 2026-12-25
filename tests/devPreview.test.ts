import { describe, expect, test } from "bun:test";
import {
  buildDevPreview,
  forceDevPull,
  isDevMode,
} from "../dashboard/server/devPreview";
import { AutopayStore, SecretBox } from "../modules/autopayStore";
import { createMemoryTables } from "./memoryTables";

const target = {
  email: "ada@hackclub.com",
  month: "December 2026",
  paid: false,
  deactivated: false,
  amountCents: 800,
  paymentCode: "1234",
};
const link = "https://hcb.hackclub.com/donations/start/hq";

describe("dev preview", () => {
  test("is off unless switched on, and always off in production", () => {
    expect(isDevMode({})).toBe(false);
    expect(isDevMode({ DASH_DEV_MODE: "true" })).toBe(true);
    expect(isDevMode({ DASH_DEV_MODE: "true", NODE_ENV: "production" })).toBe(
      false,
    );
  });

  test("shows the amount, names and memos", () => {
    const preview = buildDevPreview(
      "recA",
      target,
      { sourceOrgName: "Club", enabled: true },
      link,
    );
    expect(preview.pull).toMatchObject({
      amountUsd: 8,
      from: "Club",
      nameAndMemo: "Claude December 2026 PAY-1234",
    });
    expect(preview.pull.skippedBecause).toBeUndefined();
    expect(preview.donation.donorName).toBe("ada [SUB-recA]");
  });

  test("says why nothing would be pulled", () => {
    expect(
      buildDevPreview("recA", { ...target, paid: true }, undefined, link).pull
        .skippedBecause,
    ).toContain("already covered");
    expect(
      buildDevPreview("recA", target, undefined, link).pull.skippedBecause,
    ).toBe("auto-pay is off");
  });
});

describe("forced pull", () => {
  async function connectedStore() {
    const store = new AutopayStore(createMemoryTables(), new SecretBox("k"));
    await store.saveLogin("recA", { accessToken: "a", refreshToken: "r" });
    await store.setSource("recA", {
      orgId: "org_1",
      orgName: "Club",
      enabled: true,
    });
    return store;
  }

  test("sends the code even when the month is paid, without logging an attempt", async () => {
    const store = await connectedStore();
    const sent: string[] = [];
    const hcb = {
      createTransfer: async (_: string, input: { name: string }) => {
        sent.push(input.name);
        return { id: "xfer1", status: "pending" };
      },
    };
    await forceDevPull({ store, hcb }, "recA", { ...target, paid: true });
    expect(sent).toEqual(["Claude December 2026 PAY-1234"]);
    expect(await store.listAttempts("recA", "December 2026")).toHaveLength(0);
  });

  test("a refused pull in an unpaid month leaves no strike behind", async () => {
    const store = await connectedStore();
    const hcb = {
      createTransfer: async () => {
        throw new Error("Amount exceeds balance");
      },
    };
    await expect(forceDevPull({ store, hcb }, "recA", target)).rejects.toThrow(
      "balance",
    );
    expect(await store.listAttempts("recA", "December 2026")).toHaveLength(0);
  });
});
