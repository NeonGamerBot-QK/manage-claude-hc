import { describe, expect, test } from "bun:test";
import { needsAutopaySetup } from "../dashboard/server/autopayPrompt";

const ready = {
  available: true,
  connected: true,
  enabled: true,
  needsReconnect: false,
};

describe("needsAutopaySetup", () => {
  test("asks flagged members without working auto-pay", () => {
    for (const status of [
      { ...ready, connected: false },
      { ...ready, enabled: false },
      { ...ready, needsReconnect: true },
    ])
      expect(needsAutopaySetup(true, status)).toBe(true);
  });
  test("leaves everyone else alone", () => {
    expect(needsAutopaySetup(true, ready)).toBe(false);
    expect(needsAutopaySetup(false, { ...ready, connected: false })).toBe(
      false,
    );
    expect(
      needsAutopaySetup(true, { ...ready, available: false, connected: false }),
    ).toBe(false);
  });
});
