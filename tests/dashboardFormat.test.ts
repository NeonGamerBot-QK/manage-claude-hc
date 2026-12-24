import { describe, expect, test } from "bun:test";
import { buildHcbTransactionUrl } from "../dashboard/src/lib/format";

describe("buildHcbTransactionUrl", () => {
  test("drops the txn_ prefix", () =>
    expect(buildHcbTransactionUrl("txn_abc123")).toBe(
      "https://hcb.hackclub.com/transactions/abc123",
    ));
  test("keeps an ID that has no prefix", () =>
    expect(buildHcbTransactionUrl("abc123")).toBe(
      "https://hcb.hackclub.com/transactions/abc123",
    ));
});
