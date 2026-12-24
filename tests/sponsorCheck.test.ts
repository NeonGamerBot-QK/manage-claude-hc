import { test, expect, describe } from "bun:test";
import {
  buildSponsorCheckMessage,
  shouldSendSponsorCheck,
} from "../modules/sponsorCheck";

const NOW = new Date("2026-11-30T12:00:00Z");
const base = {
  email: "kid@gmail.com",
  slackId: "U123ABC",
  deactivated: false,
  createdTime: "2026-10-01T00:00:00Z",
};

describe("shouldSendSponsorCheck", () => {
  test("includes an old, active, non-Hack Club user", () =>
    expect(shouldSendSponsorCheck(base, NOW)).toBe(true));
  test("skips @hackclub.com emails (case-insensitive)", () =>
    expect(
      shouldSendSponsorCheck({ ...base, email: "Person@HackClub.com" }, NOW),
    ).toBe(false));
  test("does not treat lookalike domains as Hack Club", () =>
    expect(
      shouldSendSponsorCheck(
        { ...base, email: "a@hackclub.com.evil.org" },
        NOW,
      ),
    ).toBe(true));
  test("skips users added 15 days ago or less", () => {
    expect(
      shouldSendSponsorCheck(
        { ...base, createdTime: "2026-11-20T00:00:00Z" },
        NOW,
      ),
    ).toBe(false);
    expect(
      shouldSendSponsorCheck(
        { ...base, createdTime: "2026-11-14T00:00:00Z" },
        NOW,
      ),
    ).toBe(true);
  });
  test("skips deactivated users and users without a Slack ID", () => {
    expect(shouldSendSponsorCheck({ ...base, deactivated: true }, NOW)).toBe(
      false,
    );
    expect(shouldSendSponsorCheck({ ...base, slackId: undefined }, NOW)).toBe(
      false,
    );
  });
});

test("message bolds the removal warning", () => {
  const message = buildSponsorCheckMessage();
  expect(message).toContain("*If you no longer have an HQ sponsor");
  expect(message).toContain("December Claude.*");
});
