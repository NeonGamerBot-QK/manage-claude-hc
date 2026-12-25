import { describe, expect, test } from "bun:test";
import { buildHcbTransactionUrl } from "../dashboard/src/lib/format";

describe("buildHcbTransactionUrl", () => {
  test("drops the txn_ prefix", () =>
    expect(buildHcbTransactionUrl("txn_abc123")).toBe(
      "https://hcb.hackclub.com/transactions/abc123",
    ));
  test("sends donation IDs to hcbscan", () =>
    expect(buildHcbTransactionUrl("don_abc123")).toBe(
      "https://hcbscan.3kh0.net/txn/don_abc123",
    ));
});
