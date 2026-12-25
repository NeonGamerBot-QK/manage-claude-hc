import { expect, mock, test } from "bun:test";

// Stand-ins for Airtable and Slack so the real billing.deactivateForFailedAutopay runs end to end.
const dms: { to: string; text: string }[] = [];
const writes: string[] = [];
const month = new Date().toLocaleString("en-US", {
  month: "long",
  year: "numeric",
});
mock.module("../modules/airtable", () => ({
  getRecords: async (table: string) =>
    table === "Payments"
      ? [
          {
            id: "recPay",
            fields: {
              Month: month,
              person: ["recU"],
              "payment-id-confirmation": "1234",
            },
            _rawJson: { createdTime: new Date().toISOString() },
          },
        ]
      : [],
  getRecord: async (table: string) =>
    table === "Payments"
      ? {
          id: "recPay",
          fields: {
            Month: month,
            person: ["recU"],
            "payment-id-confirmation": "1234",
          },
          _rawJson: { createdTime: new Date().toISOString() },
        }
      : {
          id: "recU",
          fields: {
            Email: "ada@hackclub.com",
            "Slack ID": "U123",
            "Claude Paying Orgs": ["recOrg"],
            Payments: ["recPay"],
          },
        },
  updateRecords: async (table: string, rows: { fields: object }[]) => {
    writes.push(`${table}:${JSON.stringify(rows[0]!.fields)}`);
  },
  createRecords: async () => [],
}));
mock.module("../modules/slack", () => ({
  sendSlackDm: async (to: string, text: string) => {
    dms.push({ to, text });
  },
}));
mock.module("../modules/claude", () => ({
  demoteToNoClaude: async () => true,
}));
mock.module("../modules/hcb", () => ({
  getHqDonations: async () => [],
  getHqPaymentTransactions: async () => [],
  getHqTransactions: async () => [],
  getHqBalanceCents: async () => 0,
  getHqDonationLink: async () => "https://hcb.hackclub.com/donations/start/hq",
  buildHcbTransferUrl: () => "https://hcb.hackclub.com/disbursements/new",
  TRANSFER_CATEGORY_NOTE: "",
  // Bun's module mocks leak into later test files, so this one behaves like the real thing.
  getTransferText: (tx: { memo?: string; reason?: string }) =>
    [tx.memo, tx.reason].filter(Boolean).join(" "),
  isAnthropicCharge: () => false,
}));

test("the third failed pull alerts neon first, then deactivates the person and flags Airtable", async () => {
  const { deactivateForFailedAutopay } = await import("../modules/billing");
  const { ADMIN_SLACK_ID } = await import("../modules/config");
  await deactivateForFailedAutopay(
    "recU",
    "Failed pulls:\n1. insufficient balance",
    false,
    false,
  );

  expect(dms[0]!.to).toBe(ADMIN_SLACK_ID);
  expect(dms[0]!.text).toContain("failed for the third time");
  expect(dms[0]!.text).toContain("insufficient balance");
  expect(
    dms.some((dm) => dm.to === "U123" && dm.text.includes("deactivated")),
  ).toBe(true);
  expect(writes.some((write) => write.includes('"Demoted":true'))).toBe(true);
  expect(
    writes.some((write) => write.includes('"account deactivated":true')),
  ).toBe(true);
});
